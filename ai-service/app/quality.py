"""
Stage 0 — judge the PHOTOGRAPH before spending 30 seconds reading it.

Every other stage in this service assumes the image is legible.  None of them
can tell the difference between "this receipt has no TIN printed on it" and
"this photo is too blurry to read the TIN", so both come back as a missing
field and the user is left guessing which it was.

Four cheap measurements answer that before the pipeline starts:

  blur        variance of the Laplacian.  A sharp edge produces large second
              derivatives; a blurred one spreads the same intensity change
              over many pixels, so the variance collapses.
  paper/ink   the 92nd and 5th percentiles of grey — the paper level and the
              print level.  Their GAP is what OCR actually needs, and it is
              the measurement a document demands: a receipt is mostly white,
              so its mean grey level is high and its global standard
              deviation low no matter how good the photo is.  Judging a scan
              by mean brightness calls every clean white page overexposed.
  resolution  the short side in pixels.  Below ~600 px the recogniser is
              reading glyphs a few pixels tall and will guess.

Blur is measured after stretching the grey range to 0-255.  Without that,
dimming an image lowers its Laplacian variance even though every edge is
still perfectly sharp, and a photo taken in low light gets reported as
blurred — the wrong advice, since the fix is light, not a steadier hand.

The thresholds are deliberately generous: this gate exists to catch photos
that are *obviously* unreadable, not to second-guess a usable one.  A
borderline image still goes through the full pipeline and is scored
normally — the arithmetic checks are a better judge of a marginal image than
any pixel statistic.

Blur is scale-dependent, so the measurement is taken on a fixed-height copy;
otherwise a 4032 px phone photo and a 900 px scan are not comparable.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import cv2
import numpy as np

# A blurred photo is the one failure the user can actually fix, by taking
# another one, so it is the only condition that blocks the pipeline by
# default.  Everything else warns.
BLUR_REJECT = 35.0
BLUR_WARN = 90.0
PAPER_DARK = 110.0       # the page itself is dim -> shot in poor light
INK_WASHED = 150.0       # even the darkest print is pale -> blown out
SEPARATION_LOW = 60.0    # paper-to-ink gap below this and OCR starts guessing
SEPARATION_REJECT = 25.0
MIN_SHORT_SIDE = 600

_MEASURE_HEIGHT = 1000          # normalise scale before measuring sharpness


@dataclass
class QualityReport:
    label: str                              # good | fair | poor | unreadable
    usable: bool                            # False -> ask for a new photo
    blur_score: float
    paper_level: float
    ink_level: float
    separation: float
    width: int
    height: int
    warnings: list[str] = field(default_factory=list)
    advice: list[str] = field(default_factory=list)

    def dict(self) -> dict:
        return {
            "label": self.label,
            "usable": self.usable,
            "blur_score": round(self.blur_score, 1),
            "paper_level": round(self.paper_level, 1),
            "ink_level": round(self.ink_level, 1),
            "separation": round(self.separation, 1),
            "resolution": f"{self.width}x{self.height}",
            "warnings": self.warnings,
            "advice": self.advice,
        }


def _grey_for_measurement(img: np.ndarray) -> np.ndarray:
    grey = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) if img.ndim == 3 else img
    h = grey.shape[0]
    if h > _MEASURE_HEIGHT:
        scale = _MEASURE_HEIGHT / float(h)
        grey = cv2.resize(grey, (max(int(grey.shape[1] * scale), 1), _MEASURE_HEIGHT),
                          interpolation=cv2.INTER_AREA)
    return grey


def assess(image_bytes: bytes) -> QualityReport:
    """Decode and score an upload.  Raises ValueError on an undecodable file."""
    buf = np.frombuffer(image_bytes, np.uint8)
    img = cv2.imdecode(buf, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Could not decode image bytes")
    return assess_image(img)


def assess_image(img: np.ndarray) -> QualityReport:
    h, w = img.shape[:2]
    grey = _grey_for_measurement(img)

    paper = float(np.percentile(grey, 92))
    ink = float(np.percentile(grey, 5))
    separation = paper - ink

    # Stretch to full range before measuring sharpness, so exposure and focus
    # are reported independently instead of a dim photo reading as a blurred one.
    stretched = cv2.normalize(grey, None, 0, 255, cv2.NORM_MINMAX)
    blur = float(cv2.Laplacian(stretched, cv2.CV_64F).var())

    warnings: list[str] = []
    advice: list[str] = []
    usable = True

    if blur < BLUR_REJECT:
        warnings.append("Image is too blurred to read reliably")
        advice.append("Hold the phone steady, tap the receipt to focus, and take another photo")
        usable = False
    elif blur < BLUR_WARN:
        warnings.append("Image is slightly out of focus")
        advice.append("A sharper photo would improve accuracy")

    if separation < SEPARATION_REJECT:
        warnings.append("Almost no contrast between the print and the paper")
        advice.append("Retake the photo in even light, without flash or shadow across the receipt")
        usable = False
    elif separation < SEPARATION_LOW:
        warnings.append("Print is faint against the paper")
        advice.append("Faded thermal receipts read poorly — check the totals carefully")

    if paper < PAPER_DARK:
        warnings.append("Photo is underexposed")
        advice.append("Move somewhere brighter — avoid photographing receipts in a car or a bag")
    elif ink > INK_WASHED and separation < SEPARATION_LOW:
        warnings.append("Photo is washed out")
        advice.append("Turn the flash off; thermal paper reflects it straight back")

    if min(h, w) < MIN_SHORT_SIDE:
        warnings.append(f"Low resolution ({w}x{h})")
        advice.append("Fill the frame with the receipt instead of cropping a wider photo")

    if not usable:
        label = "unreadable"
    elif not warnings:
        label = "good"
    elif len(warnings) == 1:
        label = "fair"
    else:
        label = "poor"

    return QualityReport(label=label, usable=usable, blur_score=blur, paper_level=paper,
                         ink_level=ink, separation=separation, width=w, height=h,
                         warnings=warnings, advice=advice)
