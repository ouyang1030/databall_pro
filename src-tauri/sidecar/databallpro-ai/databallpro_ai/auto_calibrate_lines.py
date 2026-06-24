"""Line-based auto-calibration (classical CV, no ML model needed).

Where `auto_calibrate_cv` fits a quad to the green grass *blob* — and so
fails whenever the visible grass isn't the actual pitch rectangle (partial
view, grass spilling past the touchline, frame-cropped corners) — this module
calibrates against the **white line markings**, which are the only features
that actually pin down pitch geometry.

Pipeline:

    1. Green ROI mask                → restrict the search to the pitch.
    2. White-line mask (top-hat)     → isolate the painted markings.
    3. Distance transform of lines   → a cheap chamfer field.
    4. Multi-hypothesis seeds        → the visible region is matched against
       several candidate pitch sub-rectangles ("am I looking at the whole
       pitch? the left half? around a box?") so a *partial* broadcast view
       still gets a roughly-right starting pose. This is the key fix over a
       single green-blob seed, which only works when the whole field is in
       frame.
    5. Refine each seed so the *projected* FIFA pitch-line template (boundary,
       halfway, boxes, circle, penalty arcs) lands on top of the detected
       white pixels — minimising mean chamfer over the sample points inside
       the frame. Keep the best.
    6. Accept only when the mean chamfer is small AND the quad is geometrically
       sane; otherwise return `None` so the dispatcher falls through to the
       next strategy / manual UI. The whole point: never confidently emit a
       garbage calibration.

Set ``DBP_CALIB_DEBUG=/path/to/dir`` to dump the green mask, white-line mask,
and the projected best-fit overlay for inspection.

Pure OpenCV (Apache-2.0) + scipy (BSD-3) + numpy (BSD-3) — no weights, no
training, no license entanglement.
"""

from __future__ import annotations

import logging
import os

from .auto_calibrate_cv import (
    HSV_GREEN_LOWER,
    HSV_GREEN_UPPER,
    AutoCalibResult,
    _order_quad,
    _passes_geometry,
)

LOGGER = logging.getLogger("databallpro-ai.auto_calibrate_lines")

# ─── FIFA pitch model (metres) ──────────────────────────────────────────
FIELD_L = 105.0
FIELD_W = 68.0
PA_DEPTH = 16.5
PA_HALF = 20.16
GA_DEPTH = 5.5
GA_HALF = 9.16
PEN_SPOT = 11.0
CENTER_CIRCLE = 9.15
PA_ARC = 9.15

FIFA_CORNERS = (
    (0.0, 0.0),
    (FIELD_L, 0.0),
    (FIELD_L, FIELD_W),
    (0.0, FIELD_W),
)

# Candidate pitch sub-rectangles (x0, y0, x1, y1 in metres) the visible green
# region might correspond to. Ordered roughly most-to-least common framing.
SEED_HYPOTHESES = (
    (0.0, 0.0, FIELD_L, FIELD_W),        # whole pitch
    (0.0, 0.0, 60.0, FIELD_W),           # left ~half + a bit
    (45.0, 0.0, FIELD_L, FIELD_W),       # right ~half + a bit
    (22.0, 0.0, 83.0, FIELD_W),          # central third (halfway camera)
    (0.0, 0.0, 40.0, FIELD_W),           # around the left penalty box
    (65.0, 0.0, FIELD_L, FIELD_W),       # around the right penalty box
)

# ─── Tuning ─────────────────────────────────────────────────────────────
WHITE_TOPHAT_KERNEL = 17     # structuring element for the line top-hat
DT_CLIP = 40.0              # px — cap the chamfer field
COST_TRUNC = 8.0           # px — robust truncation: a model point on blank grass
                           #      (an unobserved far-side line in a partial view)
                           #      contributes at most this, instead of dominating
                           #      the mean. Keeps the optimiser smooth + descendable.
INLIER_TAU = 4.0           # px — a projected model point this close to a detected
                           #      line counts as an inlier
ACCEPT_INLIER_RATIO = 0.50 # accept when ≥50% of in-frame model points are inliers
MIN_INFRAME_RATIO = 0.12   # ≥12% of model points must project on-screen
MIN_CONFIDENCE = 0.50
MODEL_POINT_SPACING = 1.0  # metres between sampled template points
MAX_REFINE_ITERS = 800
# The long central markings (touchlines, halfway, center circle) carry far more
# sampled points than a penalty box, so an unweighted chamfer mean lets the
# optimiser nail the centre and leave a *visible* penalty area to drift — which
# mislocates the field ends (the "left box drawn where there is none / right box
# off-screen" symptom). Up-weight the end markings (PA / GA / penalty arcs) so
# their alignment actually steers the fit. Only in-frame points contribute, so
# an off-screen far box never gets a vote.
PA_WEIGHT = 3.0


def auto_calibrate_lines(frame_bgr, seed_quad=None) -> AutoCalibResult | None:
    """Refine a line-aligned 4-corner calibration, or return `None`.

    `seed_quad` is an optional 4×[x, y] pixel quad (TL, TR, BR, BL) used as one
    of the optimisation seeds — typically the green-mask result from
    `auto_calibrate_cv`. Several pitch-sub-rectangle hypotheses are tried in
    addition, and the lowest-chamfer fit wins.
    """
    try:
        import cv2  # type: ignore[import-not-found]
        import numpy as np  # type: ignore[import-not-found]
        from scipy.optimize import minimize  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError(
            f"auto_calibrate_lines requires opencv + numpy + scipy: {exc}"
        ) from exc

    h, w = frame_bgr.shape[:2]

    green = _green_mask(cv2, np, frame_bgr)
    if green is None:
        LOGGER.debug("auto_calibrate_lines: no green ROI")
        return None

    white = _white_line_mask(cv2, np, frame_bgr, green)
    if int(white.sum()) < 255 * 200:  # essentially no painted lines visible
        LOGGER.debug("auto_calibrate_lines: too few white-line pixels")
        return None

    # Chamfer field: distance (px) from each pixel to the nearest white line,
    # clipped so blank corners don't swamp the cost.
    dt = cv2.distanceTransform(255 - white, cv2.DIST_L2, 3)
    np.clip(dt, 0.0, DT_CLIP, out=dt)

    model, weights = _model_points(np)
    field_corners = np.asarray(FIFA_CORNERS, dtype=np.float32)

    seeds = _candidate_seeds(cv2, np, green, seed_quad)
    if not seeds:
        LOGGER.debug("auto_calibrate_lines: no usable seeds")
        return None

    # Refine every seed; keep the one with the highest inlier ratio (fraction of
    # in-frame template points landing on a detected line). Inlier ratio — not
    # raw mean distance — is what discriminates a true fit from a plausible-but-
    # wrong one in a partial view.
    best_ratio = -1.0
    best_quad = None
    for seed in seeds:
        ratio, quad = _refine(cv2, np, minimize, dt, seed, model, weights, field_corners, w, h)
        if ratio > best_ratio:
            best_ratio, best_quad = ratio, quad

    _maybe_debug_dump(cv2, np, frame_bgr, green, white, best_quad, model, field_corners, w, h)

    if best_quad is None or not _passes_geometry(best_quad):
        LOGGER.debug("auto_calibrate_lines: no fit passed the geometry gate")
        return None
    if best_ratio < ACCEPT_INLIER_RATIO:
        LOGGER.debug(
            "auto_calibrate_lines: best inlier ratio %.2f below accept gate", best_ratio
        )
        return None

    confidence = max(0.0, min(1.0, best_ratio))
    if confidence < MIN_CONFIDENCE:
        return None

    LOGGER.info(
        "auto_calibrate_lines: accepted (inliers=%.0f%%, conf=%.2f)",
        100 * best_ratio,
        confidence,
    )
    return AutoCalibResult(
        points_pixel=best_quad,
        confidence=confidence,
        method="opencv-linefit",
    )


def refine_seed_against_lines(frame_bgr, seed_quad):
    """Refine ONE seed quad against the white-line + center-circle chamfer field
    WITHOUT the full-pitch geometry gate, returning ``(refined_quad, inlier_ratio)``
    or ``None``.

    This is the partial-/center-view companion to :func:`auto_calibrate_lines`:
    when a keypoint fit gives a good pose but the reprojected FIFA corners sit
    off-screen (so the aspect/convexity gate can't apply), we still want to snap
    the projected pitch *template* — which includes the halfway line, penalty
    boxes AND the center circle (see ``_model_points``) — onto the actually-
    detected white pixels. Aligning to the circle is exactly what stabilises a
    center-circle view, where the bare keypoint homography is ill-conditioned.

    Acceptance is by inlier ratio only (no corner-quad geometry gate), so it
    works on partial broadcast framings. Returns ``None`` when there aren't
    enough markings or the refined fit doesn't clear the inlier gate.
    """
    try:
        import cv2  # type: ignore[import-not-found]
        import numpy as np  # type: ignore[import-not-found]
        from scipy.optimize import minimize  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError(
            f"refine_seed_against_lines requires opencv + numpy + scipy: {exc}"
        ) from exc

    h, w = frame_bgr.shape[:2]
    green = _green_mask(cv2, np, frame_bgr)
    if green is None:
        return None
    white = _white_line_mask(cv2, np, frame_bgr, green)
    if int(white.sum()) < 255 * 200:
        return None
    dt = cv2.distanceTransform(255 - white, cv2.DIST_L2, 3)
    np.clip(dt, 0.0, DT_CLIP, out=dt)

    model, weights = _model_points(np)
    field_corners = np.asarray(FIFA_CORNERS, dtype=np.float32)
    seed = _order_quad([list(p) for p in seed_quad])
    ratio, quad = _refine(cv2, np, minimize, dt, seed, model, weights, field_corners, w, h)
    if quad is None or ratio < ACCEPT_INLIER_RATIO:
        LOGGER.debug("refine_seed_against_lines: inlier ratio %.2f below gate", ratio)
        return None
    return quad, float(ratio)


# ─── seeding ────────────────────────────────────────────────────────────
def _candidate_seeds(cv2, np, green, seed_quad):
    """Build a list of TL,TR,BR,BL pixel-corner seeds.

    Each seed is a guess at where the four *full-pitch* FIFA corners sit in
    pixel space. We derive them by assuming the visible green region maps to a
    candidate pitch sub-rectangle, solving that little homography, then
    projecting the full pitch corners out through it. Plus the caller's
    green-mask quad as one more hypothesis.
    """
    seeds: list[list[list[float]]] = []

    if seed_quad is not None:
        seeds.append(_order_quad([list(p) for p in seed_quad]))

    roi_quad = _seed_from_green(cv2, np, green)
    if roi_quad is not None:
        roi = np.asarray(_order_quad(roi_quad), dtype=np.float32)
        fifa = np.asarray(FIFA_CORNERS, dtype=np.float64)
        for (x0, y0, x1, y1) in SEED_HYPOTHESES:
            base = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]  # TL,TR,BR,BL
            # Try all 4 corner-assignment rotations so behind-goal / end-on
            # framings (pitch length running vertically) are covered, not just
            # side-on views.
            for k in range(4):
                sub = np.asarray(base[k:] + base[:k], dtype=np.float32)
                try:
                    h_sub = cv2.getPerspectiveTransform(sub, roi)  # field → pixel
                except cv2.error:
                    continue
                full = _project(np, h_sub, fifa)
                if full is None:
                    continue
                seeds.append(_order_quad(full.tolist()))

    return seeds


def _refine(cv2, np, minimize, dt, seed, model, weights, field_corners, w, h):
    """Powell-minimise a robust (truncated) chamfer from one seed.

    Returns (inlier_ratio, quad). We optimise the weighted truncated mean —
    smooth and descendable, with far-side unobserved lines capped so they can't
    dominate and end markings (`weights`) up-weighted so the visible penalty
    boxes steer the fit — then score by (unweighted) inlier ratio for selection.
    """

    def cost(params):
        quad = params.reshape(4, 2).astype(np.float32)
        try:
            h_inv = cv2.getPerspectiveTransform(field_corners, quad)
        except cv2.error:
            return 1e6
        proj = _project(np, h_inv, model)
        if proj is None:
            return 1e6
        xs, ys = proj[:, 0], proj[:, 1]
        inside = (xs >= 0) & (xs < w) & (ys >= 0) & (ys < h)
        if float(inside.mean()) < MIN_INFRAME_RATIO:
            return 1e6
        xi = np.clip(xs[inside].astype(np.int32), 0, w - 1)
        yi = np.clip(ys[inside].astype(np.int32), 0, h - 1)
        chamfer = np.minimum(dt[yi, xi], COST_TRUNC)
        win = weights[inside]
        wsum = float(win.sum())
        if wsum <= 0.0:
            return 1e6
        return float((chamfer * win).sum() / wsum)

    res = minimize(
        cost,
        np.asarray(seed, dtype=np.float64).reshape(-1),
        method="Powell",
        options={"maxiter": MAX_REFINE_ITERS, "xtol": 0.5, "ftol": 1e-3},
    )
    quad = _order_quad(res.x.reshape(4, 2).tolist())
    ratio = _inlier_ratio(cv2, np, dt, quad, model, field_corners, w, h)
    return (ratio, quad)


# ─── masks ──────────────────────────────────────────────────────────────
def _green_mask(cv2, np, frame_bgr):
    """Largest green region, morphologically cleaned, as a uint8 0/255 mask."""
    hsv = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2HSV)
    mask = cv2.inRange(hsv, np.asarray(HSV_GREEN_LOWER), np.asarray(HSV_GREEN_UPPER))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    biggest = max(contours, key=cv2.contourArea)
    if cv2.contourArea(biggest) < 0.10 * frame_bgr.shape[0] * frame_bgr.shape[1]:
        return None
    filled = np.zeros(mask.shape, dtype=np.uint8)
    cv2.drawContours(filled, [biggest], -1, 255, thickness=cv2.FILLED)
    return filled


def _white_line_mask(cv2, np, frame_bgr, green):
    """Painted lines: bright thin structures (top-hat) that are also low-
    saturation, restricted to a dilated pitch ROI so stand/ad-board whites
    don't leak in."""
    gray = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2GRAY)
    kernel = cv2.getStructuringElement(
        cv2.MORPH_ELLIPSE, (WHITE_TOPHAT_KERNEL, WHITE_TOPHAT_KERNEL)
    )
    tophat = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, kernel)
    _, lines = cv2.threshold(tophat, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)

    hsv = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2HSV)
    low_sat = cv2.inRange(hsv[:, :, 1], 0, 90)

    roi = cv2.dilate(
        green, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)), iterations=1
    )
    out = cv2.bitwise_and(lines, low_sat)
    out = cv2.bitwise_and(out, roi)
    return out


def _seed_from_green(cv2, np, green):
    """4-corner pixel quad of the green ROI's min-area rectangle (TL,TR,BR,BL)."""
    contours, _ = cv2.findContours(green, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    box = cv2.boxPoints(cv2.minAreaRect(max(contours, key=cv2.contourArea)))
    return box.astype(float).tolist()


# ─── model template ─────────────────────────────────────────────────────
def _model_points(np):
    """Densely-sampled points (metres) along every standard pitch marking, with
    a parallel per-point weight array. End markings (penalty areas, goal areas,
    penalty arcs) are weighted `PA_WEIGHT`; the rest 1.0. Returns `(pts, weights)`."""
    pts: list[tuple[float, float]] = []
    wts: list[float] = []

    def line(x1, y1, x2, y2, weight=1.0):
        n = max(2, int(round(np.hypot(x2 - x1, y2 - y1) / MODEL_POINT_SPACING)))
        for i in range(n + 1):
            t = i / n
            pts.append((x1 + (x2 - x1) * t, y1 + (y2 - y1) * t))
            wts.append(weight)

    def arc(cx, cy, r, a0, a1, weight=1.0):
        n = max(2, int(round(abs(a1 - a0) * r / MODEL_POINT_SPACING)))
        for i in range(n + 1):
            a = a0 + (a1 - a0) * i / n
            pts.append((cx + r * np.cos(a), cy + r * np.sin(a)))
            wts.append(weight)

    L, W = FIELD_L, FIELD_W
    # boundary
    line(0, 0, L, 0); line(L, 0, L, W); line(L, W, 0, W); line(0, W, 0, 0)
    # halfway
    line(L / 2, 0, L / 2, W)
    # penalty areas (up-weighted)
    for sx, sgn in ((0.0, 1.0), (L, -1.0)):
        d = sgn * PA_DEPTH
        line(sx, W / 2 - PA_HALF, sx + d, W / 2 - PA_HALF, PA_WEIGHT)
        line(sx + d, W / 2 - PA_HALF, sx + d, W / 2 + PA_HALF, PA_WEIGHT)
        line(sx + d, W / 2 + PA_HALF, sx, W / 2 + PA_HALF, PA_WEIGHT)
    # goal areas (up-weighted)
    for sx, sgn in ((0.0, 1.0), (L, -1.0)):
        d = sgn * GA_DEPTH
        line(sx, W / 2 - GA_HALF, sx + d, W / 2 - GA_HALF, PA_WEIGHT)
        line(sx + d, W / 2 - GA_HALF, sx + d, W / 2 + GA_HALF, PA_WEIGHT)
        line(sx + d, W / 2 + GA_HALF, sx, W / 2 + GA_HALF, PA_WEIGHT)
    # center circle
    arc(L / 2, W / 2, CENTER_CIRCLE, 0.0, 2.0 * np.pi)
    # penalty arcs (only the part outside the box; up-weighted)
    half = float(np.arccos((PA_DEPTH - PEN_SPOT) / PA_ARC))
    arc(PEN_SPOT, W / 2, PA_ARC, -half, half, PA_WEIGHT)
    arc(L - PEN_SPOT, W / 2, PA_ARC, np.pi - half, np.pi + half, PA_WEIGHT)

    return np.asarray(pts, dtype=np.float64), np.asarray(wts, dtype=np.float64)


def _project(np, h_inv, model):
    """Apply a 3×3 homography to Nx2 field points → Nx2 pixel points."""
    n = model.shape[0]
    homog = np.hstack([model, np.ones((n, 1))])
    proj = homog @ h_inv.T
    denom = proj[:, 2]
    if not np.all(np.isfinite(denom)) or np.any(np.abs(denom) < 1e-9):
        return None
    out = proj[:, :2] / denom[:, None]
    if not np.all(np.isfinite(out)):
        return None
    return out


def _inlier_ratio(cv2, np, dt, quad, model, field_corners, w, h):
    """Fraction of *in-frame* template points within INLIER_TAU px of a detected
    line. 0.0 when too little of the template is on-screen or H is degenerate."""
    try:
        h_inv = cv2.getPerspectiveTransform(
            field_corners, np.asarray(quad, dtype=np.float32)
        )
    except cv2.error:
        return 0.0
    proj = _project(np, h_inv, model)
    if proj is None:
        return 0.0
    xs, ys = proj[:, 0], proj[:, 1]
    inside = (xs >= 0) & (xs < w) & (ys >= 0) & (ys < h)
    if float(inside.mean()) < MIN_INFRAME_RATIO:
        return 0.0
    xi = np.clip(xs[inside].astype(np.int32), 0, w - 1)
    yi = np.clip(ys[inside].astype(np.int32), 0, h - 1)
    return float((dt[yi, xi] < INLIER_TAU).mean())


def _maybe_debug_dump(cv2, np, frame_bgr, green, white, quad, model, field_corners, w, h):
    """Dump masks + the projected best-fit overlay when DBP_CALIB_DEBUG is set."""
    out_dir = os.environ.get("DBP_CALIB_DEBUG")
    if not out_dir:
        return
    try:
        os.makedirs(out_dir, exist_ok=True)
        cv2.imwrite(os.path.join(out_dir, "calib_green.png"), green)
        cv2.imwrite(os.path.join(out_dir, "calib_white.png"), white)
        overlay = frame_bgr.copy()
        if quad is not None:
            h_inv = cv2.getPerspectiveTransform(
                field_corners, np.asarray(quad, dtype=np.float32)
            )
            proj = _project(np, h_inv, model)
            if proj is not None:
                for x, y in proj.astype(np.int32):
                    if 0 <= x < w and 0 <= y < h:
                        cv2.circle(overlay, (int(x), int(y)), 1, (0, 255, 255), 2)
        cv2.imwrite(os.path.join(out_dir, "calib_overlay.png"), overlay)
        LOGGER.info("auto_calibrate_lines: debug images written to %s", out_dir)
    except Exception as exc:  # noqa: BLE001 — debug must never break calibration
        LOGGER.warning("auto_calibrate_lines: debug dump failed: %s", exc)
