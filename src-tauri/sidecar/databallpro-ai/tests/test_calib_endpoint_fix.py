"""Tests for the penalty-area endpoint-accuracy fixes:
  • `_model_points` up-weights the end markings (PA / GA / arcs).
  • `_atlas_correspondences` drops points with no nearby detection (phantom
    handles extrapolated into unobserved regions)."""

from __future__ import annotations

import numpy as np

from databallpro_ai.auto_calibrate_lines import PA_WEIGHT, _model_points
from databallpro_ai.auto_calibrate_tvcalib import (
    SUPPORT_RADIUS_PX,
    _atlas_correspondences,
)


def test_model_points_upweights_end_markings():
    pts, wts = _model_points(np)
    assert pts.shape[0] == wts.shape[0]
    assert wts.shape[0] > 0
    # Two weight tiers: 1.0 (central markings) and PA_WEIGHT (end markings).
    assert float(wts.min()) == 1.0
    assert float(wts.max()) == PA_WEIGHT
    # A meaningful share of points are up-weighted, but not all of them.
    up = int((wts == PA_WEIGHT).sum())
    assert 0 < up < wts.shape[0]


# A full-frame quad: FIFA corners map to the whole 1920×1080 frame.
_FULL_FRAME_QUAD = [[0.0, 0.0], [1920.0, 0.0], [1920.0, 1080.0], [0.0, 1080.0]]


def test_atlas_correspondences_unfiltered_covers_more_than_supported():
    full = _atlas_correspondences(_FULL_FRAME_QUAD, 1920, 1080)
    # One detection near the center spot (52.5, 34) → pixel (960, 540).
    supported = _atlas_correspondences(
        _FULL_FRAME_QUAD, 1920, 1080, support_px=[[960.0, 540.0]]
    )
    assert full is not None and supported is not None
    # Filtering by a single central detection keeps strictly fewer points...
    assert 0 < len(supported) < len(full)
    # ...and every kept point lies within the support radius of that detection.
    for px, py, _fx, _fy in supported:
        assert np.hypot(px - 960.0, py - 540.0) <= SUPPORT_RADIUS_PX + 1e-6
    # A far-corner atlas point (top-left, field 0,0 → pixel 0,0) must be dropped.
    assert all(not (px < 200 and py < 200) for px, py, _fx, _fy in supported)


def test_atlas_correspondences_no_support_keeps_corner():
    full = _atlas_correspondences(_FULL_FRAME_QUAD, 1920, 1080)
    assert full is not None
    # Without a support set the top-left corner (0,0) survives.
    assert any(px < 50 and py < 50 for px, py, _fx, _fy in full)
