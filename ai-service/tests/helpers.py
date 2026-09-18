"""
Build an OcrResult from a textual layout so parser behaviour can be tested
without an image or an OCR engine.

A receipt is given as a list of rows.  A row is either a plain string (one
fragment starting at x=40) or a list of (text, x) fragments, in pixels on a
notional 800 px wide page.  Each fragment is split into tokens exactly the
way the OCR layer splits a detector box.
"""
from __future__ import annotations

from app.ocr import OcrResult, Word, group_into_lines

CHAR_W = 9
LINE_H = 22


def build(rows, page_width: int = 800) -> OcrResult:
    words: list[Word] = []
    y = 20
    frag = 0
    for row in rows:
        frags = [(row, 40)] if isinstance(row, str) else row
        for text, x in frags:
            cursor = x
            for tok in text.split():
                w = CHAR_W * len(tok)
                words.append(Word(tok, 98.0, cursor, y, w, LINE_H - 4, frag))
                cursor += w + CHAR_W
            frag += 1
        y += LINE_H + 8
    lines = group_into_lines(words)
    return OcrResult(words=words, lines=lines, mean_conf=98.0,
                     raw_text="\n".join(l.text for l in lines), engine="fixture",
                     page_width=page_width, page_height=y)


def R(*frags):
    """Right-aligned helper: R(('desc', 40), ('1', 420), ('189.00', 560), ('189.00', 700))"""
    return list(frags)


def right(text: str, right_edge: int) -> tuple[str, int]:
    """Place a fragment so that its right edge lands on `right_edge`."""
    return (text, right_edge - CHAR_W * len(text))
