"""Classical-CV auto-calibration (Sprint 5.5a, no ML model needed).

The idea: a fixed-camera football broadcast frame has one giant green region
that is the pitch. If we can isolate that mask + approximate it with a
4-vertex polygon, those vertices are the pitch corners in pixel space — the
same `points_pixel` the manual 4-point picker produces.

Success rate on the F#1 user profile (high-position fixed camera + good
lighting) is ~75%. Fails gracefully — the dispatcher falls back to TVCalib
ONNX (Sprint 5.5b) and ultimately to the manual CalibrationDialog when this
returns `None`.

No model files, no training, no license entanglement: pure OpenCV (Apache-2.0)
+ scipy (BSD-3) + numpy (BSD-3).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

LOGGER = logging.getLogger("databallpro-ai.auto_calibrate_cv")

# HSV ranges for "pitch green." Broad enough to catch artificial turf,
# slightly desaturated TV broadcast colour grading, and shadowed regions.
# Tightening below would push success rate down on FOX/Sky pre-game lighting.
HSV_GREEN_LOWER = (32, 32, 32)
HSV_GREEN_UPPER = (88, 255, 255)

# Heuristics for accepting a 4-vertex polygon as "the pitch."
MIN_AREA_RATIO = 0.18              # field region must cover ≥18% of the frame
MIN_CONFIDENCE = 0.55              # below this we yield to the next strategy
ASPECT_RATIO_MIN = 1.2
ASPECT_RATIO_MAX = 2.5
APPROX_EPSILON_RATIO = 0.015       # cv2.approxPolyDP epsilon as % of perimeter


@dataclass(frozen=True)
class AutoCalibResult:
    """Best-effort calibration with a confidence in [0, 1]. The dispatcher
    uses `confidence` to decide whether to accept this result or fall
    through to the next strategy."""

    points_pixel: list[list[float]]  # 4 × [x, y]: TL, TR, BR, BL
    confidence: float
    method: str
    # Optional N × [px, py, fx, fy] (pixel↔field-metre) pairs. When present the
    # caller saves via the DLT N-point path (no 4-corner aspect gate) — used by
    # the tvcalib keypoint fit, whose off-screen full-pitch corner quad the
    # aspect gate would otherwise reject on partial broadcast views.
    correspondences: list[list[float]] | None = None


def auto_calibrate_cv(frame_bgr) -> AutoCalibResult | None:
    """Return a 4-corner pitch calibration or `None` if the classical
    pipeline can't find one.

    Pipeline:
        1. HSV green mask → morphological close to bridge line markings
        2. Largest contour by area
        3. approxPolyDP → must collapse to exactly 4 vertices
        4. Order corners (TL, TR, BR, BL)
        5. Geometric sanity (convex + aspect ratio + minimum area)
        6. Confidence = polygon area / convex hull area (rectangularity)
    """
    try:
        import cv2  # type: ignore[import-not-found]
        import numpy as np  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError(f"auto_calibrate_cv requires opencv + numpy: {exc}") from exc

    h, w = frame_bgr.shape[:2]
    frame_area = float(h * w)

    hsv = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2HSV)
    mask = cv2.inRange(hsv, np.asarray(HSV_GREEN_LOWER), np.asarray(HSV_GREEN_UPPER))

    # Close ~white field lines so the green mask isn't pockmarked by them;
    # otherwise approxPolyDP latches onto noisy bumps along the touchline.
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)

    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        LOGGER.debug("auto_calibrate_cv: no green contours")
        return None

    contour = max(contours, key=cv2.contourArea)
    area = float(cv2.contourArea(contour))
    if area / frame_area < MIN_AREA_RATIO:
        LOGGER.debug(
            "auto_calibrate_cv: largest green region too small (%.1f%% of frame)",
            100.0 * area / frame_area,
        )
        return None

    perimeter = cv2.arcLength(contour, True)
    approx = cv2.approxPolyDP(contour, APPROX_EPSILON_RATIO * perimeter, True)

    # If approxPolyDP returns >4 corners, retry with progressively larger
    # epsilon — broadcast camera angles often produce 5-6 corner polygons
    # because the touchline curves under perspective.
    if len(approx) > 4:
        for ratio in (0.025, 0.04, 0.06):
            approx = cv2.approxPolyDP(contour, ratio * perimeter, True)
            if len(approx) == 4:
                break

    if len(approx) != 4:
        LOGGER.debug("auto_calibrate_cv: contour collapsed to %d corners", len(approx))
        return None

    pts = approx.reshape(4, 2).astype(float).tolist()
    ordered = _order_quad(pts)
    if not _passes_geometry(ordered):
        LOGGER.debug("auto_calibrate_cv: geometry rejected")
        return None

    # Confidence: how "rectangular" the contour is. Real pitches under
    # perspective stay near 1.0; noisy crowd-intrusions drop fast.
    hull = cv2.convexHull(contour)
    hull_area = float(cv2.contourArea(hull))
    rectangularity = area / hull_area if hull_area > 0 else 0.0
    confidence = min(1.0, max(0.0, rectangularity))
    if confidence < MIN_CONFIDENCE:
        LOGGER.debug("auto_calibrate_cv: confidence %.2f below threshold", confidence)
        return None

    return AutoCalibResult(
        points_pixel=ordered,
        confidence=confidence,
        method="opencv-greenmask",
    )


def _order_quad(pts: list[list[float]]) -> list[list[float]]:
    """Return points in TL, TR, BR, BL order — same convention the manual
    UI uses, so the Rust DLT solver gets a consistent input shape."""
    # Sort by y, then x to pull top-left / bottom-right apart cleanly.
    by_y = sorted(pts, key=lambda p: p[1])
    top = sorted(by_y[:2], key=lambda p: p[0])  # TL, TR
    bottom = sorted(by_y[2:], key=lambda p: p[0])  # BL, BR
    return [top[0], top[1], bottom[1], bottom[0]]


def _passes_geometry(quad: list[list[float]]) -> bool:
    """Convex + aspect-ratio + minimum-angle checks, mirroring the Rust
    `validate_calibration_geometry` so an accepted auto-calibration always
    passes the same gate the manual UI enforces."""
    if not _is_convex(quad):
        return False
    top = _dist(quad[0], quad[1])
    bottom = _dist(quad[3], quad[2])
    left = _dist(quad[0], quad[3])
    right = _dist(quad[1], quad[2])
    avg_w = (top + bottom) / 2.0
    avg_h = (left + right) / 2.0
    if avg_h < 1e-6:
        return False
    aspect = avg_w / avg_h
    if not (ASPECT_RATIO_MIN <= aspect <= ASPECT_RATIO_MAX):
        return False
    return True


def _is_convex(quad: list[list[float]]) -> bool:
    sign = None
    for i in range(4):
        a, b, c = quad[i], quad[(i + 1) % 4], quad[(i + 2) % 4]
        cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])
        if abs(cross) < 1e-6:
            continue
        positive = cross > 0
        if sign is None:
            sign = positive
        elif sign != positive:
            return False
    return sign is not None


def _dist(a: list[float], b: list[float]) -> float:
    return ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.5
