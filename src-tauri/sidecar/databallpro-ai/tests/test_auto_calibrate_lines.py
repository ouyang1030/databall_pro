"""Line-based auto-calibration tests.

Strategy: render a *synthetic* broadcast frame — green field + white markings
drawn through a known ground-truth homography — then check the refiner
recovers that homography (its returned pitch corners land back on the truth
corners) when handed a deliberately-perturbed seed. A second test confirms the
honest-failure contract: a frame with no lines returns ``None`` rather than a
confident-but-wrong quad.
"""

from __future__ import annotations

import numpy as np
import pytest

cv2 = pytest.importorskip("cv2")
pytest.importorskip("scipy")

from databallpro_ai.auto_calibrate_lines import (  # noqa: E402
    FIFA_CORNERS,
    auto_calibrate_lines,
    _model_points,
)

W_PX, H_PX = 1280, 720
# Ground-truth pixel positions of the four FIFA corners (TL, TR, BR, BL):
# a side-on perspective trapezoid, all four corners comfortably in frame.
TRUTH_CORNERS = np.asarray(
    [[180.0, 130.0], [1100.0, 130.0], [1240.0, 650.0], [40.0, 650.0]],
    dtype=np.float32,
)


def _render_pitch() -> np.ndarray:
    """Green field with white markings projected through TRUTH_CORNERS."""
    img = np.full((H_PX, W_PX, 3), (45, 120, 45), dtype=np.uint8)  # BGR grass
    h_inv = cv2.getPerspectiveTransform(
        np.asarray(FIFA_CORNERS, dtype=np.float32), TRUTH_CORNERS
    )

    def to_px(pts: np.ndarray) -> np.ndarray:
        homog = np.hstack([pts, np.ones((pts.shape[0], 1))])
        proj = homog @ h_inv.T
        return (proj[:, :2] / proj[:, 2:3]).astype(np.int32)

    # Draw the whole model template as one dense polyline cloud: project every
    # sampled model point and stamp a small dot. That paints all markings
    # (boundary, boxes, circle, arcs) without tracking primitive boundaries.
    model, _weights = _model_points(np)
    for x, y in to_px(model):
        cv2.circle(img, (int(x), int(y)), 1, (255, 255, 255), thickness=2)
    return img


def test_recovers_known_homography_from_perturbed_seed():
    img = _render_pitch()

    # Seed = truth corners knocked around by ±25 px (TL, TR, BR, BL order).
    rng = np.random.default_rng(7)
    seed = (TRUTH_CORNERS + rng.uniform(-25, 25, size=TRUTH_CORNERS.shape)).tolist()

    result = auto_calibrate_lines(img, seed_quad=seed)

    assert result is not None, "line-fit should accept a clean synthetic pitch"
    assert result.method == "opencv-linefit"
    assert result.confidence >= 0.4

    got = np.asarray(result.points_pixel, dtype=np.float64)
    err = np.linalg.norm(got - TRUTH_CORNERS.astype(np.float64), axis=1)
    assert err.max() < 20.0, f"corner error too large: {err}"


def test_returns_none_without_lines():
    # Plain green, no markings → no trustworthy fit → None (manual fallback).
    blank = np.full((H_PX, W_PX, 3), (45, 120, 45), dtype=np.uint8)
    seed = TRUTH_CORNERS.tolist()
    assert auto_calibrate_lines(blank, seed_quad=seed) is None
