"""Unit tests for the per-frame track One-Euro corner smoothing
(databallpro_ai.auto_calibrate._OneEuroQuad / _smooth_track_result)."""

from __future__ import annotations

import random

from databallpro_ai.auto_calibrate import _OneEuroQuad


def _quad(dx: float = 0.0, dy: float = 0.0):
    return [
        [100.0 + dx, 50.0 + dy],
        [900.0 + dx, 50.0 + dy],
        [900.0 + dx, 500.0 + dy],
        [100.0 + dx, 500.0 + dy],
    ]


def test_first_frame_passes_through():
    oe = _OneEuroQuad()
    q = _quad()
    assert oe.filter(q, 0) == q


def test_static_camera_jitter_is_damped():
    """A still camera with ±2px keypoint noise should come out steadier than
    the raw input (this is the overlay-shaking fix)."""
    random.seed(7)
    oe = _OneEuroQuad()
    base = _quad()
    raw_dev = 0.0
    smoothed_dev = 0.0
    n = 0
    for k in range(80):
        noisy = [[c + random.uniform(-2.0, 2.0) for c in pt] for pt in base]
        out = oe.filter(noisy, k * 40)
        if k > 15:  # let the filter warm up
            raw_dev += abs(noisy[0][0] - base[0][0]) + abs(noisy[0][1] - base[0][1])
            smoothed_dev += abs(out[0][0] - base[0][0]) + abs(out[0][1] - base[0][1])
            n += 1
    assert smoothed_dev < raw_dev, "smoothing should reduce jitter on a static camera"


def test_fast_pan_tracks_with_small_lag():
    """A real pan must NOT be flattened away — the filter should follow it with
    only a few pixels of lag, not freeze the overlay behind the motion."""
    oe = _OneEuroQuad()
    lag = 0.0
    n = 0
    for k in range(60):
        true_x = 100.0 + 8.0 * k  # 8 px/frame ≈ 200 px/s at 25 fps
        out = oe.filter(_quad(dx=8.0 * k), k * 40)
        if k > 25:
            lag += abs(out[0][0] - true_x)
            n += 1
    assert lag / n < 6.0, "pan tracking lag should stay small"


def test_reset_reanchors():
    oe = _OneEuroQuad()
    oe.filter(_quad(), 0)
    oe.filter(_quad(dx=5.0), 40)
    oe.reset()
    q = _quad(dx=999.0)
    # After reset the next frame is taken as-is (no smoothing across the gap).
    assert oe.filter(q, 80) == q
