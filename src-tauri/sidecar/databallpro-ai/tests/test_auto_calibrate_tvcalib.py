"""TVCalib keypoint-calibration tests.

The ONNX weights aren't shipped, so we inject a *fake* session that emits
synthetic heatmaps: one sharp peak per pitch keypoint at the location a known
ground-truth homography puts it. The test then checks the fitting path recovers
that homography (returned pitch corners land back on the truth corners). A second
test pins the graceful-degradation contract: no model file ⇒ None.
"""

from __future__ import annotations

import numpy as np
import pytest

cv2 = pytest.importorskip("cv2")
pytest.importorskip("scipy")

from databallpro_ai.auto_calibrate_tvcalib import (  # noqa: E402
    NUM_KEYPOINTS,
    PITCH_KEYPOINTS,
    auto_calibrate_tvcalib,
)
from databallpro_ai.auto_calibrate_lines import FIFA_CORNERS, _model_points  # noqa: E402

SRC_W, SRC_H = 1280, 720
HM_W, HM_H = 240, 135
TRUTH_CORNERS = np.asarray(
    [[180.0, 90.0], [1100.0, 90.0], [1240.0, 650.0], [40.0, 650.0]], dtype=np.float32
)


class _FakeInput:
    name = "input"


class _FakeSession:
    """Minimal ORT-session stand-in: returns the canned heatmaps regardless of
    the feed (the test controls them directly)."""

    def __init__(self, heatmaps: np.ndarray) -> None:
        self._heatmaps = heatmaps

    def get_inputs(self):
        return [_FakeInput()]

    def run(self, _outputs, _feed):
        return [self._heatmaps]


def _to_px(h_inv: np.ndarray, pts: np.ndarray) -> np.ndarray:
    homog = np.hstack([pts, np.ones((pts.shape[0], 1))])
    proj = homog @ h_inv.T
    return proj[:, :2] / proj[:, 2:3]


def _build_heatmaps(h_inv: np.ndarray) -> np.ndarray:
    """One channel per keypoint; a sharp peak at the projected in-frame
    location, zeros for keypoints that fall off-screen."""
    hm = np.zeros((1, NUM_KEYPOINTS, HM_H, HM_W), dtype=np.float32)
    field = np.asarray([[fx, fy] for _n, fx, fy in PITCH_KEYPOINTS], dtype=np.float64)
    px = _to_px(h_inv, field)
    for k, (sx, sy) in enumerate(px):
        if not (0 <= sx < SRC_W and 0 <= sy < SRC_H):
            continue
        gx = int(round(sx / SRC_W * HM_W))
        gy = int(round(sy / SRC_H * HM_H))
        gx = min(max(gx, 0), HM_W - 1)
        gy = min(max(gy, 0), HM_H - 1)
        hm[0, k, gy, gx] = 1.0
    return hm


def _render_pitch(h_inv: np.ndarray) -> np.ndarray:
    img = np.full((SRC_H, SRC_W, 3), (45, 120, 45), dtype=np.uint8)
    for x, y in _to_px(h_inv, _model_points(np)[0]).astype(np.int32):
        if 0 <= x < SRC_W and 0 <= y < SRC_H:
            cv2.circle(img, (int(x), int(y)), 1, (255, 255, 255), 2)
    return img


def test_recovers_homography_from_keypoint_heatmaps():
    h_inv = cv2.getPerspectiveTransform(
        np.asarray(FIFA_CORNERS, dtype=np.float32), TRUTH_CORNERS
    )
    session = _FakeSession(_build_heatmaps(h_inv))
    frame = _render_pitch(h_inv)

    result = auto_calibrate_tvcalib(frame, session=session)

    assert result is not None, "keypoint fit should succeed on clean heatmaps"
    assert result.method in ("tvcalib+linefit", "tvcalib-keypoints")
    got = np.asarray(result.points_pixel, dtype=np.float64)
    err = np.linalg.norm(got - TRUTH_CORNERS.astype(np.float64), axis=1)
    assert err.max() < 25.0, f"corner error too large: {err}"


def test_returns_none_when_model_absent(monkeypatch):
    # No session injected + no model file on disk → silent fall-through.
    monkeypatch.setenv("DATABALLPRO_AI_PITCH_MODEL", "/nonexistent/pitch_keypoints.onnx")
    blank = np.full((SRC_H, SRC_W, 3), (45, 120, 45), dtype=np.uint8)
    assert auto_calibrate_tvcalib(blank) is None


def test_too_few_keypoints_returns_none():
    # Heatmaps with only two active channels → below MIN_KEYPOINTS.
    hm = np.zeros((1, NUM_KEYPOINTS, HM_H, HM_W), dtype=np.float32)
    hm[0, 0, 40, 60] = 1.0
    hm[0, 1, 40, 180] = 1.0
    session = _FakeSession(hm)
    blank = np.full((SRC_H, SRC_W, 3), (45, 120, 45), dtype=np.uint8)
    assert auto_calibrate_tvcalib(blank, session=session) is None
