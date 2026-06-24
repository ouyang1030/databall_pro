"""TVCalib-style keypoint auto-calibration (ML path, Sprint 5.5b).

The classical line-fit (`auto_calibrate_lines`) refines a *good* seed beautifully
but can't cold-start on end-on / panned cameras — there's no reliable way to
initialise the pose from a single frame with pure CV. This module supplies that
missing initialisation with a small **pitch-keypoint detector** (the GPL-trained
part, shipped as ONNX weights only — same model as
[[project-rfdetr-training-pipeline]]: train locally, ship ONNX, post-process in
our own code).

Flow:
    1. Run `pitch_keypoints.onnx` → one heatmap channel per named pitch landmark.
    2. Peak-pick each channel; keep confident detections → (pixel, field-metre)
       correspondences against the canonical `PITCH_KEYPOINTS` atlas.
    3. RANSAC homography (field → pixel) from ≥4 correspondences.
    4. Reproject the FIFA corners → a 4-corner pixel quad.
    5. Hand that quad to the existing classical refiner as a *seed* so it snaps
       precisely onto the detected white lines (best of both worlds). If the
       refiner declines, fall back to the raw keypoint quad when enough
       keypoints agree.

Until the weights ship, `models/pitch_keypoints.onnx` is absent and this returns
`None` silently — the dispatcher just falls through to the classical path / manual.

I/O contract (see models/PITCH_KEYPOINTS_MODEL_CARD.md):

    Input   input    [1, 3, 540, 960] float32 — ImageNet-normalised, RGB, CHW
    Output  heatmaps [1, K, 135, 240] float32 — per-keypoint probability in [0,1],
                                                 channel order == PITCH_KEYPOINTS
"""

from __future__ import annotations

import logging
import os

import numpy as np

from .auto_calibrate_cv import AutoCalibResult, _order_quad
from .auto_calibrate_lines import FIFA_CORNERS, refine_seed_against_lines

LOGGER = logging.getLogger("databallpro-ai.auto_calibrate_tvcalib")

MODEL_ENV_VAR = "DATABALLPRO_AI_PITCH_MODEL"
DEFAULT_MODEL_RELATIVE = "models/pitch_keypoints.onnx"

INPUT_W = 960
INPUT_H = 540
_INPUT_NAME = "input"

IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(3, 1, 1)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(3, 1, 1)

# Acceptance / tuning.
KP_PEAK_THRESHOLD = 0.45    # heatmap peak below this ⇒ keypoint not present
MIN_KEYPOINTS = 4           # homography needs ≥4 correspondences
RANSAC_REPROJ_PX = 12.0     # inlier threshold (wider: center-circle keypoints
                             # cluster tightly; the chamfer refine is the real gate)
MIN_RAW_CONFIDENCE = 0.45   # accept the un-refined keypoint fit above this
SUBPIXEL_RADIUS = 2         # half-window (cells) for soft-argmax peak refinement
# Below this minor-axis spread (fraction of the frame diagonal) the inlier
# correspondences are near-collinear / clustered (e.g. a center-circle-only
# view) → the bare homography is ill-conditioned, so we down-weight confidence
# unless the line/circle chamfer refine rescued the pose.
MIN_SPREAD_FRAC = 0.06
# When emitting the saved/display correspondences we reproject the WHOLE atlas
# through the fitted pose and keep the in-frame ones. On a pose that's slightly
# off at the ends that manufactures handles in regions the model never observed
# (a phantom penalty box at the frame edge). Keep an atlas point only if it
# lands within this radius of an actual detected keypoint, so the control points
# reflect real evidence instead of extrapolation.
SUPPORT_RADIUS_PX = 160.0

# ─── Canonical pitch-keypoint atlas (metres on a 105×68 FIFA pitch) ──────────
# CHANNEL ORDER IS THE CONTRACT: the trained model must emit heatmaps in exactly
# this order. Mirrors the frontend `FIELD_REFERENCES` atlas (fieldReferences.ts).
L, W = 105.0, 68.0
_PA_DEPTH, _PA_HALF = 16.5, 20.16
_GA_DEPTH, _GA_HALF = 5.5, 9.16
_PEN_SPOT, _CC = 11.0, 9.15
_ARC_DY = float(np.sqrt(max(0.0, _CC * _CC - (_PA_DEPTH - _PEN_SPOT) ** 2)))

PITCH_KEYPOINTS: tuple[tuple[str, float, float], ...] = (
    # ─── Corners (4) ─────────────────────────────────────────────────────
    ("corner-tl", 0.0, 0.0), ("corner-tr", L, 0.0),
    ("corner-br", L, W), ("corner-bl", 0.0, W),
    # ─── Halfway line touchline endpoints (2) ────────────────────────────
    ("halfway-top", L / 2, 0.0), ("halfway-bot", L / 2, W),
    # ─── Center-circle tangent columns on touchlines (4) ─────────────────
    ("halfway-top-l", L / 2 - _CC, 0.0), ("halfway-top-r", L / 2 + _CC, 0.0),
    ("halfway-bot-l", L / 2 - _CC, W), ("halfway-bot-r", L / 2 + _CC, W),
    # ─── Center spot (1) ─────────────────────────────────────────────────
    ("center-spot", L / 2, W / 2),
    # ─── Center circle cardinal points (4) ───────────────────────────────
    ("center-circle-top", L / 2, W / 2 - _CC),
    ("center-circle-bot", L / 2, W / 2 + _CC),
    ("center-circle-l", L / 2 - _CC, W / 2),
    ("center-circle-r", L / 2 + _CC, W / 2),
    # ─── Center circle bounding-box corners (4) ──────────────────────────
    ("center-grid-tl", L / 2 - _CC, W / 2 - _CC),
    ("center-grid-tr", L / 2 + _CC, W / 2 - _CC),
    ("center-grid-bl", L / 2 - _CC, W / 2 + _CC),
    ("center-grid-br", L / 2 + _CC, W / 2 + _CC),
    # ─── Penalty areas (8) ───────────────────────────────────────────────
    ("pa-l-top-out", 0.0, W / 2 - _PA_HALF), ("pa-l-top-in", _PA_DEPTH, W / 2 - _PA_HALF),
    ("pa-l-bot-in", _PA_DEPTH, W / 2 + _PA_HALF), ("pa-l-bot-out", 0.0, W / 2 + _PA_HALF),
    ("pa-r-top-out", L, W / 2 - _PA_HALF), ("pa-r-top-in", L - _PA_DEPTH, W / 2 - _PA_HALF),
    ("pa-r-bot-in", L - _PA_DEPTH, W / 2 + _PA_HALF), ("pa-r-bot-out", L, W / 2 + _PA_HALF),
    # ─── Goal areas (8) ──────────────────────────────────────────────────
    ("ga-l-top-out", 0.0, W / 2 - _GA_HALF), ("ga-l-top-in", _GA_DEPTH, W / 2 - _GA_HALF),
    ("ga-l-bot-in", _GA_DEPTH, W / 2 + _GA_HALF), ("ga-l-bot-out", 0.0, W / 2 + _GA_HALF),
    ("ga-r-top-out", L, W / 2 - _GA_HALF), ("ga-r-top-in", L - _GA_DEPTH, W / 2 - _GA_HALF),
    ("ga-r-bot-in", L - _GA_DEPTH, W / 2 + _GA_HALF), ("ga-r-bot-out", L, W / 2 + _GA_HALF),
    # ─── Penalty spots (2) + arcs (4) ────────────────────────────────────
    ("pen-spot-l", _PEN_SPOT, W / 2), ("pen-spot-r", L - _PEN_SPOT, W / 2),
    ("pa-arc-l-top", _PA_DEPTH, W / 2 - _ARC_DY), ("pa-arc-l-bot", _PA_DEPTH, W / 2 + _ARC_DY),
    ("pa-arc-r-top", L - _PA_DEPTH, W / 2 - _ARC_DY), ("pa-arc-r-bot", L - _PA_DEPTH, W / 2 + _ARC_DY),
)
NUM_KEYPOINTS = len(PITCH_KEYPOINTS)

# ─── Backwards-compat: remap old 35-channel ONNX → new 41-channel atlas ─────
# The deployed model may still emit 35 channels; _run() remaps transparently.
_OLD_35_TO_NEW_41: list[int] = [
    0, 1, 2, 3, 4, 5,      # corners + halfway
    -1, -1,                  # goalline-l/r-mid → dropped
    10,                      # center-spot
    11, 12, 13, 14,          # center-circle cardinals
    19, 20, 21, 22,          # pa-l
    23, 24, 25, 26,          # pa-r
    27, 28, 29, 30,          # ga-l
    31, 32, 33, 34,          # ga-r
    35, 36,                  # pen-spots
    37, 38, 39, 40,          # pa-arcs
]


def _remap_35_to_41(heatmaps):
    """Remap old 35-channel heatmaps to the new 41-channel atlas.
    New channels (circle tangent touchlines + bounding-box corners) are
    zero-filled; dropped channels (goalline midpoints) are discarded."""
    _, hm_h, hm_w = heatmaps.shape
    out = np.zeros((NUM_KEYPOINTS, hm_h, hm_w), dtype=heatmaps.dtype)
    for old_ch, new_ch in enumerate(_OLD_35_TO_NEW_41):
        if new_ch >= 0:
            out[new_ch] = heatmaps[old_ch]
    return out


def auto_calibrate_tvcalib(frame_bgr, session=None) -> AutoCalibResult | None:
    """Keypoint-ML calibration for `frame_bgr`, or `None` if unavailable / low
    confidence. `session` is injectable for tests; production resolves the
    bundled ONNX model and caches the session."""
    if session is None:
        session = _load_session()
        if session is None:
            return None  # weights not shipped yet → silent fall-through

    h, w = frame_bgr.shape[:2]
    try:
        import cv2  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover
        raise RuntimeError(f"auto_calibrate_tvcalib requires opencv: {exc}") from exc

    heatmaps = _run(session, frame_bgr)
    if heatmaps is None or heatmaps.shape[0] != NUM_KEYPOINTS:
        LOGGER.warning(
            "auto_calibrate_tvcalib: unexpected heatmap shape %s (want %d channels)",
            None if heatmaps is None else heatmaps.shape,
            NUM_KEYPOINTS,
        )
        return None

    field_pts, pixel_pts, confs = _extract_keypoints(heatmaps, w, h)
    LOGGER.debug(
        "tvcalib: heatmap_max=%.2f confident_kp=%d/%d",
        float(heatmaps.max()), len(field_pts), NUM_KEYPOINTS,
    )
    if len(field_pts) < MIN_KEYPOINTS:
        LOGGER.debug("tvcalib: FAIL too few keypoints (%d < %d)", len(field_pts), MIN_KEYPOINTS)
        return None

    field = np.asarray(field_pts, dtype=np.float64)
    pixel = np.asarray(pixel_pts, dtype=np.float64)
    h_inv, inliers = cv2.findHomography(field, pixel, cv2.RANSAC, RANSAC_REPROJ_PX)
    if h_inv is None or inliers is None:
        return None
    n_inliers = int(inliers.sum())
    LOGGER.debug("tvcalib: RANSAC inliers=%d/%d", n_inliers, len(field_pts))
    if n_inliers < MIN_KEYPOINTS:
        # On narrow-spread views (center-circle), accept 3 inliers to let the
        # chamfer refine try — the circle template is the real accuracy gate.
        _keep = inliers.ravel().astype(bool)
        _spread = _minor_axis_spread_frac(pixel_pts, _keep, w, h)
        if n_inliers < 3 or _spread >= MIN_SPREAD_FRAC:
            LOGGER.debug("tvcalib: FAIL too few RANSAC inliers (%d < %d, spread=%.3f)",
                         n_inliers, MIN_KEYPOINTS, _spread)
            return None
        LOGGER.debug("tvcalib: %d inliers (< %d) but narrow spread (%.3f) — trying chamfer refine",
                     n_inliers, MIN_KEYPOINTS, _spread)

    fifa = np.asarray(FIFA_CORNERS, dtype=np.float64)
    quad = _project(h_inv, fifa)
    if quad is None:
        LOGGER.debug("tvcalib: FAIL corner reprojection non-finite")
        return None
    quad = _order_quad(quad.tolist())

    # Snap the keypoint pose onto the ACTUAL white lines + center circle with the
    # chamfer refine. Unlike before, this runs for full AND partial/center views
    # (no full-pitch corner-quad geometry gate) — aligning the projected circle
    # to the painted circle is exactly what rescues the ill-conditioned
    # center-circle case. On success it's the most accurate result we have, and
    # we emit on-screen atlas correspondences so the save uses the well-
    # conditioned DLT N-point path.
    refined = refine_seed_against_lines(frame_bgr, quad)
    if refined is not None:
        rquad, ratio = refined
        # Only keep atlas correspondences near a real detection — drops the
        # phantom handles a slightly-off end pose would extrapolate into frame.
        corr = _atlas_correspondences(rquad, w, h, support_px=pixel_pts)
        LOGGER.info(
            "auto_calibrate_tvcalib: keypoints + line/circle refine (inliers=%.0f%%)",
            100.0 * ratio,
        )
        return AutoCalibResult(
            points_pixel=rquad,
            confidence=float(ratio),
            method="tvcalib+linefit",
            correspondences=corr if corr and len(corr) >= MIN_KEYPOINTS else None,
        )

    # Refine declined (few markings / weak fit) → accept the raw keypoint fit,
    # but DOWN-WEIGHT confidence when the inlier correspondences are near-
    # collinear / clustered (the center-circle view): that homography is ill-
    # conditioned and likely wrong, so it should be flagged for manual review
    # rather than silently trusted.
    keep = inliers.ravel().astype(bool)
    inlier_conf = float(np.mean([c for c, k in zip(confs, keep) if k]))
    spread = _minor_axis_spread_frac(pixel_pts, keep, w, h)
    cond_factor = min(1.0, spread / MIN_SPREAD_FRAC)
    confidence = min(1.0, inlier_conf * (n_inliers / 8.0)) * cond_factor
    if confidence < MIN_RAW_CONFIDENCE:
        LOGGER.debug(
            "tvcalib: raw fit conf %.2f below gate (spread=%.3f)", confidence, spread
        )
        return None
    LOGGER.info(
        "auto_calibrate_tvcalib: keypoint-only fit (%d inliers, spread=%.3f, conf=%.2f)",
        n_inliers,
        spread,
        confidence,
    )
    # Emit the inlier (pixel↔field-metre) pairs so the caller saves via the DLT
    # N-point path. points_pixel is kept for display.
    correspondences = [
        [float(pixel_pts[i][0]), float(pixel_pts[i][1]),
         float(field_pts[i][0]), float(field_pts[i][1])]
        for i in range(len(field_pts)) if keep[i]
    ]
    return AutoCalibResult(
        points_pixel=quad,
        confidence=confidence,
        method="tvcalib-keypoints",
        correspondences=correspondences,
    )


# ─── model + inference ───────────────────────────────────────────────────────
def _resolve_model_path() -> str:
    override = os.environ.get(MODEL_ENV_VAR)
    if override:
        return override
    here = os.path.dirname(os.path.abspath(__file__))
    return os.path.normpath(os.path.join(here, "..", DEFAULT_MODEL_RELATIVE))


def _load_session():
    path = _resolve_model_path()
    if not os.path.exists(path):
        LOGGER.debug("auto_calibrate_tvcalib: no model at %s", path)
        return None
    try:
        from .backend import load_session_cached

        session, _info = load_session_cached(path)
        return session
    except Exception as exc:  # noqa: BLE001 — a bad/missing ORT must not break calibration
        LOGGER.warning("auto_calibrate_tvcalib: failed to load %s: %s", path, exc)
        return None


def _run(session, frame_bgr):
    blob = _preprocess(frame_bgr)
    input_name = _INPUT_NAME
    names = {i.name for i in session.get_inputs()}
    if input_name not in names:
        input_name = next(iter(session.get_inputs())).name
    out = session.run(None, {input_name: blob})
    heatmaps = np.asarray(out[0])
    if heatmaps.ndim == 4:  # [1, K, h, w] → [K, h, w]
        heatmaps = heatmaps[0]
    # Backwards compat: remap old 35-channel model → new 41-channel atlas
    if heatmaps.shape[0] == 35:
        heatmaps = _remap_35_to_41(heatmaps)
    return heatmaps


def _preprocess(frame_bgr):
    import cv2  # type: ignore[import-not-found]

    resized = cv2.resize(frame_bgr, (INPUT_W, INPUT_H), interpolation=cv2.INTER_LINEAR)
    rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB)
    chw = np.transpose(rgb.astype(np.float32) / 255.0, (2, 0, 1))
    chw = (chw - IMAGENET_MEAN) / IMAGENET_STD
    return np.ascontiguousarray(chw[None, ...])


def _extract_keypoints(heatmaps, src_w, src_h):
    """Peak-pick every heatmap channel; return parallel (field, pixel, conf)
    lists for channels whose peak clears KP_PEAK_THRESHOLD.

    The peak location is refined to **sub-cell** accuracy by a soft-argmax
    (probability-weighted centroid) over a small window around the integer peak.
    A 135×240 heatmap is stride-4 at 540p (≈8 px/cell at 1080p source), so the
    old centre-of-cell argmax injected several pixels of quantisation per
    keypoint — which, on a tightly-clustered center-circle view, blew up into a
    large homography error. The window centroid recovers fractional position.
    """
    _, hm_h, hm_w = heatmaps.shape
    field_pts: list[list[float]] = []
    pixel_pts: list[list[float]] = []
    confs: list[float] = []
    for k in range(NUM_KEYPOINTS):
        hm = heatmaps[k]
        idx = int(np.argmax(hm))
        peak = float(hm.flat[idx])
        if peak < KP_PEAK_THRESHOLD:
            continue
        py, px = divmod(idx, hm_w)
        cx, cy = _soft_argmax(hm, px, py, hm_w, hm_h)
        # heatmap grid → source pixel (centre-of-cell sampling)
        sx = (cx + 0.5) / hm_w * src_w
        sy = (cy + 0.5) / hm_h * src_h
        _name, fx, fy = PITCH_KEYPOINTS[k]
        field_pts.append([fx, fy])
        pixel_pts.append([sx, sy])
        confs.append(peak)
    return field_pts, pixel_pts, confs


def _soft_argmax(hm, px, py, hm_w, hm_h):
    """Probability-weighted centroid in a (2r+1)² window around (px, py).
    Falls back to the integer peak if the window weight is degenerate."""
    r = SUBPIXEL_RADIUS
    x0, x1 = max(0, px - r), min(hm_w, px + r + 1)
    y0, y1 = max(0, py - r), min(hm_h, py + r + 1)
    win = hm[y0:y1, x0:x1].astype(np.float64)
    total = float(win.sum())
    if total <= 1e-9:
        return float(px), float(py)
    ys, xs = np.mgrid[y0:y1, x0:x1]
    cx = float((win * xs).sum() / total)
    cy = float((win * ys).sum() / total)
    return cx, cy


def _minor_axis_spread_frac(pixel_pts, keep, src_w, src_h):
    """Std-dev of the inlier pixel points along their MINOR principal axis,
    as a fraction of the frame diagonal. Near 0 ⇒ near-collinear / clustered
    (ill-conditioned homography)."""
    pts = np.asarray(
        [pixel_pts[i] for i in range(len(pixel_pts)) if keep[i]], dtype=np.float64
    )
    if pts.shape[0] < 2:
        return 0.0
    d = pts - pts.mean(axis=0)
    cov = d.T @ d / pts.shape[0]
    evals = np.linalg.eigvalsh(cov)  # ascending
    minor_std = float(np.sqrt(max(evals[0], 0.0)))
    diag = float(np.hypot(src_w, src_h))
    return minor_std / diag if diag > 0 else 0.0


def _atlas_correspondences(quad, src_w, src_h, support_px=None):
    """Project every canonical atlas keypoint through the refined quad's
    homography and keep the ones that land in-frame, as N × [px, py, fx, fy].
    These on-screen, well-spread points give a well-conditioned DLT save.

    When `support_px` (the detected keypoint pixels) is given, additionally drop
    any atlas point whose projection is farther than `SUPPORT_RADIUS_PX` from
    every detection — those are pose extrapolations into unobserved regions
    (phantom penalty boxes), not real evidence."""
    import cv2  # type: ignore[import-not-found]

    field = np.asarray([[fx, fy] for _n, fx, fy in PITCH_KEYPOINTS], dtype=np.float64)
    try:
        h_inv = cv2.getPerspectiveTransform(
            np.asarray(FIFA_CORNERS, dtype=np.float32),
            np.asarray(quad, dtype=np.float32),
        )
    except cv2.error:
        return None
    homog = np.hstack([field, np.ones((field.shape[0], 1))])
    proj = homog @ np.asarray(h_inv).T
    sup = (
        np.asarray(support_px, dtype=np.float64)
        if support_px is not None and len(support_px) > 0
        else None
    )
    out: list[list[float]] = []
    for k in range(field.shape[0]):
        d = proj[k, 2]
        if not np.isfinite(d) or abs(d) < 1e-9:
            continue
        x, y = proj[k, 0] / d, proj[k, 1] / d
        if not (np.isfinite(x) and np.isfinite(y) and 0 <= x < src_w and 0 <= y < src_h):
            continue
        if sup is not None:
            if float(np.min(np.hypot(sup[:, 0] - x, sup[:, 1] - y))) > SUPPORT_RADIUS_PX:
                continue
        out.append([float(x), float(y), float(field[k, 0]), float(field[k, 1])])
    return out


def _project(h_inv, pts):
    n = pts.shape[0]
    homog = np.hstack([pts, np.ones((n, 1))])
    proj = homog @ np.asarray(h_inv).T
    denom = proj[:, 2]
    if not np.all(np.isfinite(denom)) or np.any(np.abs(denom) < 1e-9):
        return None
    out = proj[:, :2] / denom[:, None]
    if not np.all(np.isfinite(out)):
        return None
    return out
