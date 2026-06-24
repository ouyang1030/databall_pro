"""Tests for the temporal-consistency helpers that repair gross per-frame
cold-start outliers in the field track (databallpro_ai.auto_calibrate)."""

from __future__ import annotations

from databallpro_ai.auto_calibrate import (
    _MOTION_BUDGET_MAX,
    _MOTION_BUDGET_MIN,
    _carry_forward,
    _motion_budget,
    _pose_disp_frac,
)

_W, _H = 1920, 1080
# A pose that maps the FIFA pitch onto the whole frame (TL,TR,BR,BL).
_FULL = [[0.0, 0.0], [1920.0, 0.0], [1920.0, 1080.0], [0.0, 1080.0]]


def test_motion_budget_scales_with_dt_and_clamps():
    # 33 ms (frame_step=1 @ 30fps) → below the floor, so clamps to the minimum.
    assert _motion_budget(0.033) == _MOTION_BUDGET_MIN
    assert _motion_budget(10.0) == _MOTION_BUDGET_MAX
    assert _MOTION_BUDGET_MIN < _motion_budget(0.15) <= _MOTION_BUDGET_MAX
    assert _motion_budget(0.0) == _MOTION_BUDGET_MIN


def test_pose_disp_zero_for_identical_pose():
    assert _pose_disp_frac(_FULL, _FULL, _W, _H) == 0.0


def test_pose_disp_small_for_small_shift():
    # An 8px whole-frame shift is well under the per-frame floor budget.
    shifted = [[x + 8.0, y] for x, y in _FULL]
    assert _pose_disp_frac(_FULL, shifted, _W, _H) < _MOTION_BUDGET_MIN


def test_pose_disp_large_for_gross_pose_change():
    # The field squeezed into a small central box — the visible pitch moves a long
    # way, exactly the gross-outlier signature (center circle on the penalty box).
    squeezed = [[760.0, 440.0], [1160.0, 440.0], [1160.0, 640.0], [760.0, 640.0]]
    assert _pose_disp_frac(_FULL, squeezed, _W, _H) > 0.15


def test_pose_disp_robust_to_offscreen_corners():
    # Two poses whose VISIBLE field is nearly identical but whose (off-screen)
    # FIFA corners differ wildly: a zoomed view where corners extrapolate far
    # outside the frame. The metric must read this as ~no motion (the old
    # corner-distance metric blew up here and false-triggered every frame).
    zoom_a = [[-4000.0, -1500.0], [6000.0, -1480.0], [6020.0, 2600.0], [-4020.0, 2580.0]]
    zoom_b = [[-4000.0, -1500.0], [6000.0, -1480.0], [6020.0, 2600.0], [-4019.0, 2581.0]]
    assert _pose_disp_frac(zoom_a, zoom_b, _W, _H) < _MOTION_BUDGET_MIN


def test_carry_forward_holds_pose_at_zero_confidence():
    res = _carry_forward(_FULL)
    assert res.confidence == 0.0
    assert res.method == "carry"
    assert res.correspondences is None
    assert res.points_pixel == [[float(x), float(y)] for x, y in _FULL]
