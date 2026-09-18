"""
Stage 3 — OCR with pluggable engines.

Two free, fully-offline engines behind ONE data model:

  * "rapid"     RapidOCR (PP-OCR detection + recognition models running on
                onnxruntime).  Apache-2.0, no account, no API key, CPU only.
                Trained on photographed natural-scene text, so it copes with
                phone photos, shadows and slight blur far better than
                Tesseract, and its detector returns one box per text
                *fragment* ("Saving", "(6.99)") which is exactly the column
                geometry the item-table parser needs.
  * "tesseract" Kept as a fallback (and for the report's A/B comparison).

Both are normalised into the same Word / Line structures, so extract.py never
knows which engine produced the text.  A Word here is a *token* (no internal
whitespace) with a bounding box; a Line is a visual row rebuilt by
y-overlap clustering, NOT by trusting the engine's own line numbering.

Engine selection:  OCR_ENGINE=rapid|tesseract|auto   (default auto = rapid
if importable, else tesseract).
"""
from __future__ import annotations

import logging
import os
import re
from dataclasses import dataclass, field

import numpy as np

from .segment import recover_spaces

log = logging.getLogger("invosmart.ocr")

DEFAULT_TESSERACT_CONFIG = "--oem 3 --psm 6"


# ── Data model ───────────────────────────────────────────────────────────────
@dataclass
class Word:
    text: str
    conf: float          # 0-100
    x: int
    y: int
    w: int
    h: int
    frag: int = -1       # id of the detector fragment this token came from

    @property
    def cx(self) -> float:
        return self.x + self.w / 2

    @property
    def cy(self) -> float:
        return self.y + self.h / 2

    @property
    def right(self) -> int:
        return self.x + self.w

    @property
    def bottom(self) -> int:
        return self.y + self.h


@dataclass
class Line:
    words: list[Word] = field(default_factory=list)

    @property
    def text(self) -> str:
        return " ".join(w.text for w in self.words)

    @property
    def y(self) -> float:
        return float(np.mean([w.cy for w in self.words])) if self.words else 0.0

    @property
    def top(self) -> float:
        return float(min(w.y for w in self.words)) if self.words else 0.0

    @property
    def bottom(self) -> float:
        return float(max(w.bottom for w in self.words)) if self.words else 0.0

    @property
    def height(self) -> float:
        return float(np.median([w.h for w in self.words])) if self.words else 0.0

    @property
    def left(self) -> int:
        return min(w.x for w in self.words) if self.words else 0

    @property
    def right(self) -> int:
        return max(w.right for w in self.words) if self.words else 0

    @property
    def conf(self) -> float:
        return float(np.mean([w.conf for w in self.words])) if self.words else 0.0


@dataclass
class OcrResult:
    words: list[Word]
    lines: list[Line]
    mean_conf: float
    raw_text: str
    engine: str = "unknown"
    page_width: int = 0
    page_height: int = 0


# ── Engine availability ──────────────────────────────────────────────────────
_RAPID = None          # cached RapidOCR instance
_RAPID_FAILED = False


def _rapid_engine():
    """Lazily construct RapidOCR once (model load is ~1 s)."""
    global _RAPID, _RAPID_FAILED
    if _RAPID is not None or _RAPID_FAILED:
        return _RAPID
    try:
        try:
            from rapidocr import RapidOCR            # rapidocr >= 2 (PP-OCRv4/v5/v6 models)
            params = {"Global.log_level": "warning"}
            # OCR_REC_LANG=en swaps in the English-only PP-OCRv4 recogniser
            # (downloaded once, ~10 MB).  It keeps inter-word spaces more
            # reliably than the bundled multilingual model on dense
            # uppercase product names; the bundled model works offline.
            rec_lang = os.getenv("OCR_REC_LANG", "").lower()
            if rec_lang and rec_lang != "ch":
                try:
                    from rapidocr import LangRec, ModelType, OCRVersion
                    params.update({"Rec.lang_type": getattr(LangRec, rec_lang.upper()),
                                   "Rec.ocr_version": OCRVersion.PPOCRV4,
                                   "Rec.model_type": ModelType.MOBILE})
                except (ImportError, AttributeError):
                    log.warning("OCR_REC_LANG=%s not supported by this rapidocr version", rec_lang)
            _RAPID = RapidOCR(params=params)
        except ImportError:
            from rapidocr_onnxruntime import RapidOCR  # legacy package name
            _RAPID = RapidOCR()
    except Exception as e:                            # pragma: no cover
        log.warning("RapidOCR unavailable (%s) — falling back to Tesseract", e)
        _RAPID_FAILED = True
    return _RAPID


def available_engines() -> list[str]:
    out = []
    if _rapid_engine() is not None:
        out.append("rapid")
    try:
        import pytesseract  # noqa: F401
        out.append("tesseract")
    except ImportError:
        pass
    return out


def resolve_engine(engine: str | None = None) -> str:
    engine = (engine or os.getenv("OCR_ENGINE", "auto")).lower()
    if engine == "auto":
        return "rapid" if _rapid_engine() is not None else "tesseract"
    if engine == "rapid" and _rapid_engine() is None:
        return "tesseract"
    return engine


# ── Public entry point ───────────────────────────────────────────────────────
def run_ocr(image: np.ndarray, engine: str | None = None, lang: str = "eng",
            config: str = DEFAULT_TESSERACT_CONFIG) -> OcrResult:
    """
    image: BGR or grayscale numpy array (the output of preprocess()).
    """
    engine = resolve_engine(engine)
    if engine == "rapid":
        words = _run_rapid(image)
    else:
        words = _run_tesseract(image, lang=lang, config=config)

    h, w = image.shape[:2]
    words = _drop_off_column_noise(words, page_width=w)
    lines = group_into_lines(words)
    mean_conf = float(np.mean([x.conf for x in words])) if words else 0.0
    raw_text = "\n".join(l.text for l in lines)
    return OcrResult(words=words, lines=lines, mean_conf=mean_conf, raw_text=raw_text,
                     engine=engine, page_width=w, page_height=h)


# ── RapidOCR ─────────────────────────────────────────────────────────────────
_NON_LATIN = re.compile(r"[^\x00-\x7F£€]")


def _run_rapid(image: np.ndarray) -> list[Word]:
    eng = _rapid_engine()
    if eng is None:
        return _run_tesseract(image)
    if image.ndim == 2:
        import cv2
        image = cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)

    res = eng(image)
    # rapidocr>=2 returns an object with .boxes/.txts/.scores; the legacy
    # package returns (list_of_[box, text, score], elapse).
    if res is None:
        return []
    if hasattr(res, "boxes"):
        if res.boxes is None:
            return []
        triples = list(zip(res.boxes, res.txts, res.scores))
    else:
        triples = res[0] or []

    words: list[Word] = []
    for frag_id, (box, text, score) in enumerate(triples):
        text = (text or "").strip()
        if not text:
            continue
        # A fragment that is mostly non-Latin glyphs is the recogniser
        # hallucinating characters on background texture (a wall, a poster,
        # a patterned table) — Malaysian receipts are Latin-script.
        if len(_NON_LATIN.findall(text)) > max(1, len(text) // 3):
            continue
        text = _NON_LATIN.sub("", text).strip()
        if not text:
            continue
        pts = np.asarray(box, dtype=np.float32).reshape(-1, 2)
        x0, y0 = pts[:, 0].min(), pts[:, 1].min()
        x1, y1 = pts[:, 0].max(), pts[:, 1].max()
        conf = float(score) * 100.0
        words.extend(_split_fragment(text, conf, int(x0), int(y0), int(x1 - x0), int(y1 - y0), frag_id))
    return words


def _split_fragment(text: str, conf: float, x: int, y: int, w: int, h: int, frag_id: int) -> list[Word]:
    """
    A detector box usually holds several tokens ("Gross Total", "1 189.00").
    Split on whitespace and hand each token a share of the box width in
    proportion to its character count.  Approximate, but the *order* and the
    left/right edges — which is all the column logic depends on — are exact.
    """
    # Recover word boundaries the recogniser dropped ("DESLYINTENSIVE…").
    text = recover_spaces(text)
    tokens = text.split()
    if not tokens:
        return []
    if len(tokens) == 1:
        return [Word(text, conf, x, y, max(w, 1), max(h, 1), frag_id)]
    total_chars = sum(len(t) for t in tokens) + (len(tokens) - 1)  # spaces count
    unit = w / max(total_chars, 1)
    out, cursor = [], float(x)
    for tok in tokens:
        tw = unit * len(tok)
        out.append(Word(tok, conf, int(round(cursor)), y, max(int(round(tw)), 1), max(h, 1), frag_id))
        cursor += tw + unit
    return out


# ── Tesseract ────────────────────────────────────────────────────────────────
def _run_tesseract(image: np.ndarray, lang: str = "eng", config: str = DEFAULT_TESSERACT_CONFIG) -> list[Word]:
    import pytesseract
    from pytesseract import Output

    win = r"C:\Program Files\Tesseract-OCR\tesseract.exe"
    if os.path.exists(win):
        pytesseract.pytesseract.tesseract_cmd = win

    data = pytesseract.image_to_data(image, config=config, lang=lang, output_type=Output.DICT)
    words: list[Word] = []
    for i in range(len(data["text"])):
        text = (data["text"][i] or "").strip()
        try:
            conf = float(data["conf"][i])
        except (TypeError, ValueError):
            conf = -1.0
        if not text or conf < 0:
            continue
        # Tesseract "words" can contain internal spaces when psm merges cells.
        words.extend(_split_fragment(text, conf, int(data["left"][i]), int(data["top"][i]),
                                     int(data["width"][i]), int(data["height"][i]), i))
    return words


# ── Shared post-processing ───────────────────────────────────────────────────
def _drop_off_column_noise(words: list[Word], page_width: int) -> list[Word]:
    """
    Receipt text lives in one vertical band.  Fragments far outside the band
    that contains ~90 % of the text mass are background (posters, a second
    receipt at the edge of the frame).  Only applied when there are enough
    words to estimate the band robustly.
    """
    if len(words) < 12:
        return words
    lefts = np.array([w.x for w in words])
    rights = np.array([w.right for w in words])
    lo, hi = np.percentile(lefts, 5), np.percentile(rights, 95)
    margin = 0.12 * max(hi - lo, 1)
    return [w for w in words if w.right >= lo - margin and w.x <= hi + margin]


def group_into_lines(words: list[Word], overlap_ratio: float = 0.45) -> list[Line]:
    """
    Rebuild visual rows.  Two tokens share a row when their vertical extents
    overlap by at least `overlap_ratio` of the smaller height.  Overlap is
    more robust than centre-distance on receipts where a wrapped product
    name (small font) sits next to a tall price column, and it never drifts
    down a long page the way a running-mean anchor does.
    """
    if not words:
        return []
    ordered = sorted(words, key=lambda w: (w.cy, w.x))
    lines: list[Line] = []
    cur = Line(words=[ordered[0]])
    cur_top, cur_bot = ordered[0].y, ordered[0].bottom

    for w in ordered[1:]:
        inter = min(cur_bot, w.bottom) - max(cur_top, w.y)
        smaller = max(1.0, min(cur_bot - cur_top, w.h))
        if inter / smaller >= overlap_ratio:
            cur.words.append(w)
            # Grow the row's band only by the median-ish extent so one tall
            # outlier cannot swallow the next row.
            cur_top = min(cur_top, w.y) if w.h < 2.0 * smaller else cur_top
            cur_bot = max(cur_bot, w.bottom) if w.h < 2.0 * smaller else cur_bot
        else:
            cur.words.sort(key=lambda t: t.x)
            lines.append(cur)
            cur = Line(words=[w])
            cur_top, cur_bot = w.y, w.bottom
    cur.words.sort(key=lambda t: t.x)
    lines.append(cur)
    return lines


def words_right_of(line: Line, anchor_word: Word) -> list[Word]:
    return [w for w in line.words if w.x >= anchor_word.right]
