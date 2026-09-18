"""
InvoSmart AI microservice.

    uvicorn app.main:app --reload --port 8001

Contract with the Node backend: this service is STATELESS and knows nothing
about your database, users or LHDN credentials. It takes bytes in, returns a
scored extraction out. Node owns auth, persistence and the MyInvois call.
Keep it that way — it makes the AI service independently testable, which is
what lets you produce clean evaluation numbers for Objective 3.
"""
from __future__ import annotations

import io
import os
import subprocess
import sys
import threading
import time

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, Response

from .classify import get_model
from .compare_view import make_comparison_panel
from .extract import extract_all
from .memory import get_store
from .ocr import Line, OcrResult, Word, available_engines, group_into_lines, resolve_engine, run_ocr
from .preprocess import preprocess, preprocess_raw

MAX_PDF_PAGES = int(os.getenv("MAX_PDF_PAGES", "10"))

app = FastAPI(title="InvoSmart AI Service", version="2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://localhost:4200"],
    allow_methods=["*"],
    allow_headers=["*"],
)

MAX_BYTES = 10 * 1024 * 1024
ALLOWED = {"image/jpeg", "image/png", "image/webp", "application/pdf"}


@app.get("/health")
def health() -> dict:
    m = get_model()
    return {"status": "ok", "classifier_loaded": m.is_loaded, "codes": len(m.codes),
            "ocr_engines": available_engines(), "ocr_default": resolve_engine()}


@app.post("/debug/compare")
async def debug_compare(file: UploadFile = File(...)) -> Response:
    """
    Returns a PNG image directly (not JSON) — original vs preprocessed,
    side by side. Open http://127.0.0.1:8001/debug/view in a browser for a
    drag-and-drop page that calls this automatically; this raw endpoint is
    for calling directly (curl, Postman, or Swagger's /docs "try it out",
    which renders image/png responses inline).
    """
    raw = await file.read()
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "File exceeds 10 MB")
    try:
        png_bytes = make_comparison_panel(raw)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return Response(content=png_bytes, media_type="image/png")


@app.get("/debug/view", response_class=HTMLResponse)
def debug_view() -> str:
    """
    A drag-and-drop page with zero dependencies (no Node, no Angular) —
    just this FastAPI service. Open http://127.0.0.1:8001/debug/view,
    drop any receipt image, see the before/after comparison instantly.
    """
    return """
<!DOCTYPE html>
<html>
<head>
  <title>InvoSmart — preprocessing comparison</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 2rem; background: #f5f5f5; }
    h1 { font-size: 1.3rem; }
    #drop {
      border: 3px dashed #999; border-radius: 12px; padding: 3rem;
      text-align: center; color: #666; background: white; cursor: pointer;
      transition: border-color 0.2s;
    }
    #drop.hover { border-color: #4a7fff; color: #4a7fff; }
    #result { margin-top: 1.5rem; }
    #result img { max-width: 100%; border: 1px solid #ddd; border-radius: 8px; }
    #status { margin-top: 0.75rem; color: #666; font-size: 0.9rem; }
    input[type=file] { display: none; }
  </style>
</head>
<body>
  <h1>InvoSmart — what the OCR engine actually sees</h1>
  <div id="drop">
    Drop a receipt image here, or click to choose a file
    <input type="file" id="fileInput" accept="image/*">
  </div>
  <div id="status"></div>
  <div id="result"></div>

  <script>
    const drop = document.getElementById('drop');
    const fileInput = document.getElementById('fileInput');
    const status = document.getElementById('status');
    const result = document.getElementById('result');

    drop.addEventListener('click', () => fileInput.click());
    drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('hover'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('hover'));
    drop.addEventListener('drop', e => {
      e.preventDefault();
      drop.classList.remove('hover');
      if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
    });
    fileInput.addEventListener('change', () => {
      if (fileInput.files.length) handleFile(fileInput.files[0]);
    });

    async function handleFile(file) {
      status.textContent = 'Processing ' + file.name + '...';
      result.innerHTML = '';
      const form = new FormData();
      form.append('file', file);
      try {
        const res = await fetch('/debug/compare', { method: 'POST', body: form });
        if (!res.ok) {
          const text = await res.text();
          status.textContent = 'Error: ' + res.status + ' ' + text;
          return;
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        result.innerHTML = '<img src="' + url + '">';
        status.textContent = 'Done — ' + file.name;
      } catch (err) {
        status.textContent = 'Error: ' + err;
      }
    }
  </script>
</body>
</html>
"""


@app.post("/extract")
async def extract(file: UploadFile = File(...), classify: bool = True,
                  engine: str | None = None) -> dict:
    """
    engine: "rapid" (default when installed), "tesseract", or "auto".
    """
    raw = await file.read()
    if len(raw) > MAX_BYTES:
        raise HTTPException(413, "File exceeds 10 MB")
    if file.content_type not in ALLOWED:
        raise HTTPException(415, f"Unsupported type {file.content_type}")

    t0 = time.perf_counter()

    eng = resolve_engine(engine)
    if file.content_type == "application/pdf":
        text_result = _try_pdf_words(raw)
        if text_result:
            # A digitally generated PDF already contains perfect text. Running
            # OCR on it would only introduce errors. Always check first.
            return _finalise_from_pdf_words(text_result, classify, t0, source="pdf_text_layer")
        pages = _pdf_pages_to_png(raw)
        # Scanned multi-page PDF: OCR every page and stack them vertically so
        # the item table / totals logic sees one long receipt.
        t_pre = time.perf_counter()
        parts, diags = [], []
        for png in pages:
            image, diag = preprocess(png, profile="tesseract" if eng == "tesseract" else "rapid")
            parts.append(run_ocr(image, engine=eng))
            diags.append(diag)
        ocr = _stack_pages(parts)
        diag = {"pages": len(pages), "per_page": diags}
        t_ocr = time.perf_counter()
    else:
        image, diag = preprocess(raw, profile="tesseract" if eng == "tesseract" else "rapid")
        t_pre = time.perf_counter()
        ocr = run_ocr(image, engine=eng)
        t_ocr = time.perf_counter()

    payload = extract_all(ocr)
    if classify:
        _attach_classification(payload)

    return {
        "source": "ocr",
        "engine": ocr.engine,
        "preprocessing": diag,
        "ocr": {
            "mean_confidence": round(ocr.mean_conf, 2),
            "word_count": len(ocr.words),
            "line_count": len(ocr.lines),
            "raw_text": ocr.raw_text,
        },
        **_payload_body(payload),
        "timings_ms": {
            "preprocess": round((t_pre - t0) * 1000),
            "ocr": round((t_ocr - t_pre) * 1000),
            "total": round((time.perf_counter() - t0) * 1000),
        },
        "needs_review": _needs_review(payload),
    }


def _payload_body(payload: dict) -> dict:
    return {
        "fields": payload["fields"],
        "items": payload["items"],
        "summary": payload["summary"],
        "checks": payload["checks"],
        "context": payload["context"],
        "unparsed_items": payload.get("unparsed_items", []),
    }


@app.post("/classify")
def classify_line(payload: dict) -> dict:
    """
    Called when a user edits an item description and wants a fresh suggestion.
    Body: {"description": "...", "supplier_name": "...", "context": {...}}
    """
    payload = payload or {}
    return get_model().predict(payload.get("description", ""), payload.get("supplier_name"),
                               payload.get("context"))


# ── Learning from corrections ────────────────────────────────────────────────
@app.post("/corrections")
def corrections(payload: dict) -> dict:
    """
    Called by the Node backend when a user SAVES an invoice whose extracted
    values were edited (or confirmed).  Body:
    {
      "document_id": "inv_123",                   optional
      "supplier_name": "Caring Pharmacy Sdn Bhd", confirmed supplier name
      "fields": {"tin": {"extracted": null, "corrected": "C1234567890"}, ...},
      "items":  [{"description": "TIDACT GEL 20G", "corrected_description": null,
                  "extracted_code": "022", "corrected_code": "022"}, ...]
    }
    Effects (immediate, no retrain needed): the code is remembered for that
    description (+supplier), the supplier profile learns TIN / registration /
    SST / phone, and the correction is logged for the next retrain.
    """
    if not isinstance(payload, dict):
        raise HTTPException(400, "JSON object expected")
    result = get_store().record(payload)
    return {"status": "ok", **result, "stats": get_store().stats()}


@app.get("/corrections/export")
def corrections_export() -> Response:
    """CSV of every corrected/confirmed line (description, code, supplier, group)
    — drop it in train/data/real_lines.csv or call POST /retrain."""
    return Response(content=get_store().export_real_lines(), media_type="text/csv")


@app.get("/learning/stats")
def learning_stats() -> dict:
    return get_store().stats()


_retrain_state = {"running": False, "last_result": None, "last_error": None, "finished_at": None}


def _retrain_job() -> None:
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    try:
        real = os.path.join(root, "train", "data", "real_lines.csv")
        os.makedirs(os.path.dirname(real), exist_ok=True)
        with open(real, "w", encoding="utf-8", newline="") as f:
            f.write(get_store().export_real_lines())
        out = subprocess.run([sys.executable, "-m", "train.train_classifier"], cwd=root,
                             capture_output=True, text=True, timeout=1800)
        _retrain_state["last_result"] = out.stdout[-4000:]
        _retrain_state["last_error"] = out.stderr[-2000:] if out.returncode else None
        if out.returncode == 0:
            get_model()._load()          # hot-swap the new model
    except Exception as e:               # pragma: no cover
        _retrain_state["last_error"] = str(e)
    finally:
        _retrain_state["running"] = False
        _retrain_state["finished_at"] = time.time()


@app.post("/retrain")
def retrain() -> dict:
    """Export corrections -> real_lines.csv, retrain the classifier in the
    background, hot-reload it when done.  Poll GET /retrain/status."""
    if _retrain_state["running"]:
        return {"status": "already_running"}
    _retrain_state.update({"running": True, "last_error": None})
    threading.Thread(target=_retrain_job, daemon=True).start()
    return {"status": "started"}


@app.get("/retrain/status")
def retrain_status() -> dict:
    return _retrain_state


def _attach_classification(payload: dict) -> None:
    model = get_model()
    supplier = (payload["fields"].get("supplier_name") or {}).get("value")
    ctx = payload.get("context", {})
    for item in payload["items"]:
        pred = model.predict(item["description"], supplier_name=supplier, context=ctx)
        item["classification_code"] = pred["code"]
        item["classification_confidence"] = pred["confidence"]
        item["classification_alternatives"] = pred["alternatives"]
        item["classification_source"] = pred["source"]
        item["classification_reason"] = pred["reason"]
    hint = model.document_code_hint(ctx)
    if hint:
        payload["document_code_hint"] = hint


def _needs_review(payload: dict) -> list[str]:
    """
    Anything under 75 goes to the user with a warning badge.
    Never auto-submit a low-confidence field to LHDN — a rejected document
    costs the SME more time than the typing you saved them.
    """
    flags = []
    optional = {"buyer_name", "registration_no", "sst", "tin", "supplier_phone", "discount_amount",
                "charge_amount", "tax_rate", "issue_time"}
    for key, f in payload["fields"].items():
        if key in optional and f["value"] is None:
            continue
        if f["value"] is None or f["confidence"] < 75:
            flags.append(key)
    for item in payload["items"]:
        if item["confidence"] < 75 or item.get("classification_confidence", 0) < 60:
            flags.append(f"item_{item['line_number']}")
    for c in payload.get("checks", []):
        if not c["ok"]:
            flags.append(f"check:{c['name']}")
    if payload.get("unparsed_items"):
        flags.append("unparsed_items")
    return flags


def _try_pdf_words(raw: bytes) -> list[dict] | None:
    """
    Extract words with REAL bounding boxes and font sizes via PyMuPDF.

    We use PyMuPDF here, not pdfplumber, for one specific reason found by
    testing against a real Stripe-generated invoice: some embedded/subset
    fonts (this document uses "Inter") have a broken ToUnicode CMap for
    certain glyphs — commonly the hyphen. pdfplumber returns those glyphs as
    a null character ("\\x00"), which silently corrupts values like an
    invoice number ("NRQESL4F\\x000006" instead of "NRQESL4F-0006") or a date
    range ("Sep 1\\x00Oct 1" instead of "Sep 1–Oct 1"). PyMuPDF decodes the
    same glyphs correctly. If you ever see a stray \\x00 in extracted PDF
    text, this is almost always the cause — a font mapping issue, not a bug
    in the regex reading it.

    Real font sizes also matter for extraction, not just correctness: the
    supplier-name heuristic in extract.py is "tallest text in the top of the
    page", and that heuristic can only work at all if the sizes are real.
    """
    try:
        import fitz  # PyMuPDF
    except ImportError:
        return None

    try:
        doc = fitz.open(stream=raw, filetype="pdf")
    except Exception:
        return None

    spans = []
    y_off = 0.0
    for pno in range(min(len(doc), MAX_PDF_PAGES)):
        page = doc[pno]
        try:
            d = page.get_text("dict")
        except Exception:
            continue
        for block in d.get("blocks", []):
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    text = span.get("text", "")
                    if not text.strip():
                        continue
                    x0, y0, x1, y1 = span["bbox"]
                    spans.append({
                        "text": text, "size": span.get("size", 10.0),
                        "x0": x0, "y0": y0 + y_off, "x1": x1, "y1": y1 + y_off,
                    })
        y_off += page.rect.height + 20

    return spans if len(spans) > 5 else None


def _pdf_pages_to_png(raw: bytes) -> list[bytes]:
    try:
        import fitz  # PyMuPDF
    except ImportError:
        raise HTTPException(400, "Scanned PDF support requires PyMuPDF")
    doc = fitz.open(stream=raw, filetype="pdf")
    return [doc[i].get_pixmap(dpi=300).tobytes("png") for i in range(min(len(doc), MAX_PDF_PAGES))]


def _stack_pages(parts: list[OcrResult]) -> OcrResult:
    """Concatenate per-page OCR results into one page by offsetting y."""
    words: list[Word] = []
    y_off, width = 0, 0
    for r in parts:
        for w in r.words:
            words.append(Word(w.text, w.conf, w.x, w.y + y_off, w.w, w.h, w.frag))
        y_off += (r.page_height or 0) + 50
        width = max(width, r.page_width)
    lines = group_into_lines(words)
    conf = sum(w.conf for w in words) / len(words) if words else 0.0
    return OcrResult(words=words, lines=lines, mean_conf=conf, raw_text="\n".join(l.text for l in lines),
                     engine=parts[0].engine if parts else "unknown", page_width=width, page_height=y_off)


def _finalise_from_pdf_words(spans: list[dict], classify: bool, t0: float, source: str) -> dict:
    """
    Build real Word/Line objects from PyMuPDF spans — same data structures
    the OCR path uses, so every downstream rule (anchors, position heuristics,
    reconciliation) runs unmodified. The only difference from the OCR path is
    where the words came from.
    """
    words: list[Word] = []
    for s in spans:
        # A PDF "span" is often several words glued together ("Invoice number").
        # Split on whitespace and distribute the span's width proportionally
        # by character count, so each resulting Word still has a sane bbox.
        tokens = s["text"].split()
        if not tokens:
            continue
        total_chars = sum(len(t) for t in tokens) or 1
        width = s["x1"] - s["x0"]
        cursor = s["x0"]
        for tok in tokens:
            w_frac = width * (len(tok) / total_chars)
            words.append(Word(
                text=tok, conf=99.0,
                x=int(cursor), y=int(s["y0"]),
                w=max(int(w_frac), 1), h=int(max(s["y1"] - s["y0"], 1)),
            ))
            cursor += w_frac

    lines = group_into_lines(words)
    raw_text = "\n".join(l.text for l in lines)
    pw = int(max((w.right for w in words), default=0)) + 10
    ph = int(max((w.bottom for w in words), default=0)) + 10
    ocr = OcrResult(words=words, lines=lines, mean_conf=99.0, raw_text=raw_text,
                    engine="pdf_text_layer", page_width=pw, page_height=ph)

    payload = extract_all(ocr)
    if classify:
        _attach_classification(payload)
    return {
        "source": source,
        "engine": "pdf_text_layer",
        "preprocessing": {"skipped": "PDF text layer read via PyMuPDF (real geometry, not OCR)"},
        "ocr": {"mean_confidence": 99.0, "word_count": len(words),
                "line_count": len(lines), "raw_text": raw_text},
        **_payload_body(payload),
        "timings_ms": {"total": round((time.perf_counter() - t0) * 1000)},
        "needs_review": _needs_review(payload),
    }