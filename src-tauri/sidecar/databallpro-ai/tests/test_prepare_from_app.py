"""Tests for app-calibration manifest export helpers."""

from __future__ import annotations

import os
import sys

import numpy as np
import pytest

cv2 = pytest.importorskip("cv2")

_TRAIN_DIR = os.path.normpath(os.path.join(os.path.dirname(__file__), "..", "training"))
if _TRAIN_DIR not in sys.path:
    sys.path.insert(0, _TRAIN_DIR)

import prepare_from_app as pfa  # noqa: E402
from keypoints import FIFA_CORNERS  # noqa: E402


def _h(corners: np.ndarray) -> np.ndarray:
    return cv2.getPerspectiveTransform(
        FIFA_CORNERS.astype(np.float32),
        corners.astype(np.float32),
    )


def test_homography_at_time_interpolates_corner_pixels():
    corners_a = np.asarray(
        [[100.0, 80.0], [800.0, 90.0], [850.0, 500.0], [70.0, 490.0]],
        dtype=np.float64,
    )
    corners_b = np.asarray(
        [[140.0, 110.0], [780.0, 120.0], [820.0, 470.0], [120.0, 455.0]],
        dtype=np.float64,
    )

    mid = pfa._homography_at_time([(0, _h(corners_a)), (1000, _h(corners_b))], 500)
    got = pfa._project(mid, FIFA_CORNERS)

    np.testing.assert_allclose(got, (corners_a + corners_b) / 2.0, atol=1e-3)
