"""Canonical 41-keypoint pitch atlas + SoccerNet annotation mapping.

The channel order here is the *contract* shared with the runtime — it MUST stay
byte-for-byte aligned with `databallpro_ai.auto_calibrate_tvcalib.PITCH_KEYPOINTS`
and the model card. `tools_check_contract()` asserts that at train/export time.

Coordinates are metres on a 105×68 FIFA pitch
(x = left goal-line → right goal-line, y = top touchline → bottom touchline).

v2: expanded from 35 → 41 keypoints to match the frontend manual picker
(`fieldReferences.ts`). Dropped goalline-l/r-mid (not in manual picker);
added 4 center-circle tangent touchline points + 4 center-circle bounding-box
corners. The bounding-box corners are critical for stabilising center-circle
views — they break the near-collinear degeneracy that made the old 35-point
bare homography ill-conditioned.
"""

from __future__ import annotations

import numpy as np

L, W = 105.0, 68.0
_PA_DEPTH, _PA_HALF = 16.5, 20.16
_GA_DEPTH, _GA_HALF = 5.5, 9.16
_PEN_SPOT, _CC = 11.0, 9.15
_ARC_DY = float(np.sqrt(max(0.0, _CC * _CC - (_PA_DEPTH - _PEN_SPOT) ** 2)))

# (name, field_x, field_y) — ORDER IS THE CONTRACT.
PITCH_KEYPOINTS: tuple[tuple[str, float, float], ...] = (
    # ─── Corners (4) ─────────────────────────────────────────────────────
    ("corner-tl", 0.0, 0.0), ("corner-tr", L, 0.0),
    ("corner-br", L, W), ("corner-bl", 0.0, W),
    # ─── Halfway line touchline endpoints (2) ────────────────────────────
    ("halfway-top", L / 2, 0.0), ("halfway-bot", L / 2, W),
    # ─── Center-circle tangent columns on touchlines (4) — NEW ───────────
    ("halfway-top-l", L / 2 - _CC, 0.0), ("halfway-top-r", L / 2 + _CC, 0.0),
    ("halfway-bot-l", L / 2 - _CC, W), ("halfway-bot-r", L / 2 + _CC, W),
    # ─── Center spot (1) ─────────────────────────────────────────────────
    ("center-spot", L / 2, W / 2),
    # ─── Center circle cardinal points (4) ───────────────────────────────
    ("center-circle-top", L / 2, W / 2 - _CC),
    ("center-circle-bot", L / 2, W / 2 + _CC),
    ("center-circle-l", L / 2 - _CC, W / 2),
    ("center-circle-r", L / 2 + _CC, W / 2),
    # ─── Center circle bounding-box corners (4) — NEW ────────────────────
    ("center-grid-tl", L / 2 - _CC, W / 2 - _CC),
    ("center-grid-tr", L / 2 + _CC, W / 2 - _CC),
    ("center-grid-bl", L / 2 - _CC, W / 2 + _CC),
    ("center-grid-br", L / 2 + _CC, W / 2 + _CC),
    # ─── Left penalty area (4) ───────────────────────────────────────────
    ("pa-l-top-out", 0.0, W / 2 - _PA_HALF),
    ("pa-l-top-in", _PA_DEPTH, W / 2 - _PA_HALF),
    ("pa-l-bot-in", _PA_DEPTH, W / 2 + _PA_HALF),
    ("pa-l-bot-out", 0.0, W / 2 + _PA_HALF),
    # ─── Right penalty area (4) ──────────────────────────────────────────
    ("pa-r-top-out", L, W / 2 - _PA_HALF),
    ("pa-r-top-in", L - _PA_DEPTH, W / 2 - _PA_HALF),
    ("pa-r-bot-in", L - _PA_DEPTH, W / 2 + _PA_HALF),
    ("pa-r-bot-out", L, W / 2 + _PA_HALF),
    # ─── Left goal area (4) ──────────────────────────────────────────────
    ("ga-l-top-out", 0.0, W / 2 - _GA_HALF),
    ("ga-l-top-in", _GA_DEPTH, W / 2 - _GA_HALF),
    ("ga-l-bot-in", _GA_DEPTH, W / 2 + _GA_HALF),
    ("ga-l-bot-out", 0.0, W / 2 + _GA_HALF),
    # ─── Right goal area (4) ─────────────────────────────────────────────
    ("ga-r-top-out", L, W / 2 - _GA_HALF),
    ("ga-r-top-in", L - _GA_DEPTH, W / 2 - _GA_HALF),
    ("ga-r-bot-in", L - _GA_DEPTH, W / 2 + _GA_HALF),
    ("ga-r-bot-out", L, W / 2 + _GA_HALF),
    # ─── Penalty spots (2) ───────────────────────────────────────────────
    ("pen-spot-l", _PEN_SPOT, W / 2),
    ("pen-spot-r", L - _PEN_SPOT, W / 2),
    # ─── Penalty arc–box intersections (4) ───────────────────────────────
    ("pa-arc-l-top", _PA_DEPTH, W / 2 - _ARC_DY),
    ("pa-arc-l-bot", _PA_DEPTH, W / 2 + _ARC_DY),
    ("pa-arc-r-top", L - _PA_DEPTH, W / 2 - _ARC_DY),
    ("pa-arc-r-bot", L - _PA_DEPTH, W / 2 + _ARC_DY),
)
NUM_KEYPOINTS = len(PITCH_KEYPOINTS)
KP_NAMES = tuple(n for n, _x, _y in PITCH_KEYPOINTS)
FIELD_XY = np.asarray([[x, y] for _n, x, y in PITCH_KEYPOINTS], dtype=np.float64)

FIFA_CORNERS = np.asarray([[0.0, 0.0], [L, 0.0], [L, W], [0.0, W]], dtype=np.float64)

# ─── Horizontal-flip identity swap table ─────────────────────────────────────
# For a horizontal flip (field x → L − x), each pair (i, j) swaps identity.
# Self-symmetric keypoints (center-spot, halfway endpoints, center-circle
# top/bot) are not listed — they keep their index under flip.
FLIP_PAIRS: list[tuple[int, int]] = [
    (0, 1),    # corner-tl ↔ corner-tr
    (2, 3),    # corner-br ↔ corner-bl
    (6, 7),    # halfway-top-l ↔ halfway-top-r
    (8, 9),    # halfway-bot-l ↔ halfway-bot-r
    (13, 14),  # center-circle-l ↔ center-circle-r
    (15, 16),  # center-grid-tl ↔ center-grid-tr
    (17, 18),  # center-grid-bl ↔ center-grid-br
    (19, 23),  # pa-l-top-out ↔ pa-r-top-out
    (20, 24),  # pa-l-top-in ↔ pa-r-top-in
    (21, 25),  # pa-l-bot-in ↔ pa-r-bot-in
    (22, 26),  # pa-l-bot-out ↔ pa-r-bot-out
    (27, 31),  # ga-l-top-out ↔ ga-r-top-out
    (28, 32),  # ga-l-top-in ↔ ga-r-top-in
    (29, 33),  # ga-l-bot-in ↔ ga-r-bot-in
    (30, 34),  # ga-l-bot-out ↔ ga-r-bot-out
    (35, 36),  # pen-spot-l ↔ pen-spot-r
    (37, 39),  # pa-arc-l-top ↔ pa-arc-r-top
    (38, 40),  # pa-arc-l-bot ↔ pa-arc-r-bot
]


# ─── SoccerNet-calibration line classes → keypoint construction ──────────────
# Each keypoint is either an intersection of two annotated line classes, the
# centroid of one class, or None (left to weight-0 / unsupervised in v1).
# Line-class strings are the SoccerNet camera-calibration set.
#
# The 8 new points (circle tangent touchline + circle bounding-box) have no
# SoccerNet line-class construction; they're filled by the homography projection
# in `full_labels_from_homography` (pitch is planar → one H labels all 41).
_I = "intersect"
_C = "centroid"
SOCCERNET_CONSTRUCTION: dict[str, tuple] = {
    "corner-tl": (_I, "Side line left", "Side line top"),
    "corner-tr": (_I, "Side line right", "Side line top"),
    "corner-br": (_I, "Side line right", "Side line bottom"),
    "corner-bl": (_I, "Side line left", "Side line bottom"),
    "halfway-top": (_I, "Middle line", "Side line top"),
    "halfway-bot": (_I, "Middle line", "Side line bottom"),
    "center-spot": (_C, "Circle central"),
    "pa-l-top-out": (_I, "Side line left", "Big rect. left top"),
    "pa-l-top-in": (_I, "Big rect. left main", "Big rect. left top"),
    "pa-l-bot-in": (_I, "Big rect. left main", "Big rect. left bottom"),
    "pa-l-bot-out": (_I, "Side line left", "Big rect. left bottom"),
    "pa-r-top-out": (_I, "Side line right", "Big rect. right top"),
    "pa-r-top-in": (_I, "Big rect. right main", "Big rect. right top"),
    "pa-r-bot-in": (_I, "Big rect. right main", "Big rect. right bottom"),
    "pa-r-bot-out": (_I, "Side line right", "Big rect. right bottom"),
    "ga-l-top-out": (_I, "Side line left", "Small rect. left top"),
    "ga-l-top-in": (_I, "Small rect. left main", "Small rect. left top"),
    "ga-l-bot-in": (_I, "Small rect. left main", "Small rect. left bottom"),
    "ga-l-bot-out": (_I, "Side line left", "Small rect. left bottom"),
    "ga-r-top-out": (_I, "Side line right", "Small rect. right top"),
    "ga-r-top-in": (_I, "Small rect. right main", "Small rect. right top"),
    "ga-r-bot-in": (_I, "Small rect. right main", "Small rect. right bottom"),
    "ga-r-bot-out": (_I, "Side line right", "Small rect. right bottom"),
}


def _fit_line(points: np.ndarray):
    """Total-least-squares line ax+by+c=0 (unit normal) through ≥2 points."""
    if points.shape[0] < 2:
        return None
    centroid = points.mean(axis=0)
    uu, ss, vh = np.linalg.svd(points - centroid)
    direction = vh[0]                      # principal axis
    normal = np.array([-direction[1], direction[0]])
    c = -normal.dot(centroid)
    return normal[0], normal[1], c


def _intersect(l1, l2):
    a1, b1, c1 = l1
    a2, b2, c2 = l2
    det = a1 * b2 - a2 * b1
    if abs(det) < 1e-9:
        return None
    x = (b1 * c2 - b2 * c1) / det
    y = (a2 * c1 - a1 * c2) / det
    return np.array([x, y])


def keypoints_from_soccernet(ann: dict, img_w: int, img_h: int):
    """Build (xy[41,2] in pixels, weight[41]) from a SoccerNet line annotation.

    weight semantics for the masked heatmap loss:
        1, target Gaussian → keypoint is constructible AND lands inside the frame
        1, target zero     → constructible but projects outside → teaches absence
        0                  → not constructible from this frame's lines (ignored)
    """
    # Pre-fit every present line class once.
    lines: dict[str, tuple] = {}
    centroids: dict[str, np.ndarray] = {}
    for cls, pts in ann.items():
        if not pts:
            continue
        arr = np.asarray([[p["x"] * img_w, p["y"] * img_h] for p in pts], dtype=np.float64)
        centroids[cls] = arr.mean(axis=0)
        fit = _fit_line(arr)
        if fit is not None:
            lines[cls] = fit

    xy = np.zeros((NUM_KEYPOINTS, 2), dtype=np.float64)
    weight = np.zeros((NUM_KEYPOINTS,), dtype=np.float64)
    for k, name in enumerate(KP_NAMES):
        spec = SOCCERNET_CONSTRUCTION.get(name)
        if spec is None:
            continue
        if spec[0] == _I:
            _, ca, cb = spec
            if ca not in lines or cb not in lines:
                continue
            pt = _intersect(lines[ca], lines[cb])
        else:  # centroid
            _, ca = spec
            if ca not in centroids:
                continue
            pt = centroids[ca]
        if pt is None or not np.all(np.isfinite(pt)):
            continue
        xy[k] = pt
        weight[k] = 1.0  # constructible; inside/outside handled by caller via target
    return xy, weight


def _project_h(h_field_to_pixel: np.ndarray, pts: np.ndarray) -> np.ndarray:
    """Project field-metre points through a 3×3 field→pixel homography.
    Non-finite (behind-camera / at-infinity) results come back as NaN."""
    homog = np.hstack([pts, np.ones((pts.shape[0], 1))])
    proj = homog @ np.asarray(h_field_to_pixel).T
    denom = proj[:, 2:3]
    denom = np.where(np.abs(denom) < 1e-9, np.nan, denom)
    return proj[:, :2] / denom


def homography_field_to_pixel(xy_px, weight, min_pts: int = 6, max_reproj_px: float = 6.0):
    """Fit a field-metre → pixel homography from the line-constructed keypoints.

    The pitch is planar, so a single homography maps EVERY canonical point — including
    the center-circle / arc / penalty-spot landmarks that have no line-intersection
    construction — to the image. Returns the 3×3 H, or None when there are too few
    well-spread correspondences or the fit is poor (so callers fall back to the
    sparse line-only labels). RANSAC + a median-reprojection gate reject degenerate
    (near-collinear) configurations that fit their own points but generalise badly.
    """
    import cv2  # training-only dependency; import lazily

    mask = np.asarray(weight) > 0
    if int(mask.sum()) < min_pts:
        return None
    src = FIELD_XY[mask].astype(np.float64)
    dst = np.asarray(xy_px)[mask].astype(np.float64)
    H, inl = cv2.findHomography(src, dst, cv2.RANSAC, max_reproj_px)
    if H is None or inl is None:
        return None
    inl = inl.ravel().astype(bool)
    if int(inl.sum()) < min_pts:
        return None
    err = np.linalg.norm(_project_h(H, src) - dst, axis=1)[inl]
    if not np.all(np.isfinite(err)) or float(np.median(err)) > max_reproj_px:
        return None
    return H


def full_labels_from_homography(H, img_w: int, img_h: int):
    """Project all 41 canonical points through H → (xy[41,2], weight[41]).

    weight=1 for every finite projection: in-frame points become Gaussians and
    off-frame points stay target-zero (see `_render_targets`), which teaches each
    channel to output 'absent' off-screen instead of firing spuriously — the fix
    for the off-screen hallucination that made the line-only labels unusable.
    """
    proj = _project_h(H, FIELD_XY)
    xy = np.zeros((NUM_KEYPOINTS, 2), dtype=np.float64)
    weight = np.zeros((NUM_KEYPOINTS,), dtype=np.float64)
    for k in range(NUM_KEYPOINTS):
        x, y = float(proj[k, 0]), float(proj[k, 1])
        if np.isfinite(x) and np.isfinite(y):
            xy[k] = (x, y)
            weight[k] = 1.0
    return xy, weight


def tools_check_contract() -> None:
    """Fail loudly if the training atlas drifts from the runtime contract."""
    try:
        from databallpro_ai.auto_calibrate_tvcalib import PITCH_KEYPOINTS as RT
    except Exception:  # noqa: BLE001 — package may not be importable on the train box
        return
    assert tuple(n for n, *_ in RT) == KP_NAMES, "keypoint order drifted from runtime!"
    assert len(RT) == NUM_KEYPOINTS
