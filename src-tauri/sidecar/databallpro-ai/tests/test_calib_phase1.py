"""Phase-1 calibration-accuracy unit tests: sub-pixel peak refinement,
conditioning (spread) guard, and the partial-view line/circle chamfer refine.
"""

from __future__ import annotations

import numpy as np
import pytest

cv2 = pytest.importorskip("cv2")
pytest.importorskip("scipy")

from databallpro_ai.auto_calibrate_tvcalib import (  # noqa: E402
    _minor_axis_spread_frac,
    _soft_argmax,
)
from databallpro_ai.auto_calibrate_lines import (  # noqa: E402
    FIFA_CORNERS,
    _model_points,
    refine_seed_against_lines,
)

SRC_W, SRC_H = 1280, 720
TRUTH = np.asarray(
    [[180.0, 90.0], [1100.0, 90.0], [1240.0, 650.0], [40.0, 650.0]], dtype=np.float32
)


def _render_pitch(h_inv):
    img = np.full((SRC_H, SRC_W, 3), (45, 120, 45), dtype=np.uint8)
    pts = _model_points(np)[0]
    homog = np.hstack([pts, np.ones((pts.shape[0], 1))])
    proj = homog @ h_inv.T
    px = proj[:, :2] / proj[:, 2:3]
    for x, y in px.astype(np.int32):
        if 0 <= x < SRC_W and 0 <= y < SRC_H:
            cv2.circle(img, (int(x), int(y)), 1, (255, 255, 255), 2)
    return img


def test_soft_argmax_recovers_subpixel_centroid():
    # A Gaussian blob centred at a fractional cell; the integer argmax can't
    # represent it but the windowed centroid should land within ~0.3 cells.
    hm = np.zeros((20, 30), dtype=np.float32)
    true_cx, true_cy = 18.7, 6.3
    ys, xs = np.mgrid[0:20, 0:30]
    blob = np.exp(-(((xs - true_cx) ** 2 + (ys - true_cy) ** 2) / (2 * 1.2**2)))
    hm += blob.astype(np.float32)
    idx = int(np.argmax(hm))
    py, px = divmod(idx, 30)
    cx, cy = _soft_argmax(hm, px, py, 30, 20)
    assert abs(cx - true_cx) < 0.3
    assert abs(cy - true_cy) < 0.3


def test_minor_axis_spread_flags_collinear_cluster():
    keep = np.ones(6, dtype=bool)
    # Near-collinear (all on a vertical line) → tiny minor-axis spread.
    collinear = [[640.0, y] for y in (300, 320, 340, 360, 380, 400)]
    spread_lo = _minor_axis_spread_frac(collinear, keep, SRC_W, SRC_H)
    # Well spread across the frame → large minor-axis spread.
    spread_pts = [[100, 100], [1100, 120], [1180, 640], [80, 600], [640, 360], [300, 500]]
    spread_hi = _minor_axis_spread_frac(spread_pts, keep, SRC_W, SRC_H)
    assert spread_lo < 0.02
    assert spread_hi > 0.1
    assert spread_hi > spread_lo


def test_refine_snaps_perturbed_seed_to_lines():
    h_inv = cv2.getPerspectiveTransform(
        np.asarray(FIFA_CORNERS, dtype=np.float32), TRUTH
    )
    frame = _render_pitch(h_inv)
    # Perturb the truth quad by a few px in each corner → the chamfer refine
    # should pull it back closer to the painted lines.
    rng = np.random.default_rng(0)
    seed = (TRUTH + rng.uniform(-9, 9, TRUTH.shape)).astype(np.float64).tolist()
    out = refine_seed_against_lines(frame, seed)
    assert out is not None, "refine should accept a near-correct seed on clean lines"
    quad, ratio = out
    refined_err = np.linalg.norm(np.asarray(quad) - TRUTH, axis=1).mean()
    seed_err = np.linalg.norm(np.asarray(seed) - TRUTH, axis=1).mean()
    assert ratio > 0.5
    assert refined_err <= seed_err + 1.0  # no worse than the seed, usually better
