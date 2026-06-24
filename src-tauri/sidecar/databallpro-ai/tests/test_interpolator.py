"""Interpolator tests.

`interpolate_tracks` runs between tracker and smoother to fill in the
gaps `frame_skip` leaves behind.  These tests pin the three branches:
  - short track / single point → pass-through
  - dense neighbour (gap ≤ 1) → no interpolation needed
  - gap exceeds `max_gap_frames` → don't fabricate, let the smoother's
    `mode='nearest'` padding handle it
  - normal gap → linear bbox + timestamp interpolation
"""

from __future__ import annotations

import pytest

from databallpro_ai.interpolator import interpolate_tracks
from databallpro_ai.smoother import TrackPoint


def _pt(
    frame_idx: int,
    ts_ms: int,
    bbox: tuple[float, float, float, float],
    cls: str = "player",
    conf: float = 0.9,
    team: int | None = 0,
) -> TrackPoint:
    return TrackPoint(
        frame_idx=frame_idx,
        ts_ms=ts_ms,
        cls=cls,
        bbox=bbox,
        conf=conf,
        team=team,
    )


def test_empty_tracks_dict_returns_empty():
    assert interpolate_tracks({}) == {}


def test_single_point_track_passes_through_unchanged():
    pt = _pt(5, 200, (10.0, 20.0, 30.0, 60.0))
    out = interpolate_tracks({7: [pt]})
    assert out[7] == [pt]


def test_consecutive_frames_no_interpolation_needed():
    # Gap == 1 → no inserts, just emit both endpoints in order.
    a = _pt(10, 400, (10.0, 20.0, 30.0, 60.0))
    b = _pt(11, 440, (11.0, 21.0, 30.0, 60.0))
    out = interpolate_tracks({1: [a, b]})
    assert out[1] == [a, b]


def test_gap_of_3_inserts_2_interpolated_frames():
    # frame_idx 0 → 3 with frame_skip=3 leaves 2 missing frames (1, 2).
    a = _pt(0, 0, (0.0, 0.0, 10.0, 10.0))
    b = _pt(3, 120, (3.0, 3.0, 10.0, 10.0))
    out = interpolate_tracks({1: [a, b]})
    assert len(out[1]) == 4
    assert [p.frame_idx for p in out[1]] == [0, 1, 2, 3]
    # Linear bbox interp: at 1/3 → 1.0; at 2/3 → 2.0
    assert out[1][1].bbox == (1.0, 1.0, 10.0, 10.0)
    assert out[1][2].bbox == (2.0, 2.0, 10.0, 10.0)
    # Timestamp interp: 0, 40, 80, 120.
    assert [p.ts_ms for p in out[1]] == [0, 40, 80, 120]


def test_gap_exceeds_max_bridges_nothing():
    # Default max_gap_frames=6 → a 7-frame gap doesn't get bridged.
    a = _pt(0, 0, (0.0, 0.0, 10.0, 10.0))
    b = _pt(8, 320, (8.0, 8.0, 10.0, 10.0))
    out = interpolate_tracks({1: [a, b]})
    assert out[1] == [a, b], "gap > max → no insertion"


def test_max_gap_threshold_is_inclusive_at_max_value():
    # Gap == max_gap_frames (6) should INSERT (≤ check), gap = 7 shouldn't.
    a = _pt(0, 0, (0.0, 0.0, 10.0, 10.0))
    b6 = _pt(6, 240, (6.0, 6.0, 10.0, 10.0))
    out_at_max = interpolate_tracks({1: [a, b6]}, max_gap_frames=6)
    assert len(out_at_max[1]) == 7, "gap=6 with max=6 → bridge"

    b7 = _pt(7, 280, (7.0, 7.0, 10.0, 10.0))
    out_over_max = interpolate_tracks({1: [a, b7]}, max_gap_frames=6)
    assert len(out_over_max[1]) == 2, "gap=7 with max=6 → no bridge"


def test_unordered_input_is_sorted_by_frame_idx():
    # Pipeline always sorts but lock the invariant in case a future
    # caller hands an unsorted dict.
    a = _pt(0, 0, (0.0, 0.0, 10.0, 10.0))
    b = _pt(3, 120, (3.0, 3.0, 10.0, 10.0))
    out = interpolate_tracks({1: [b, a]})  # reversed
    assert [p.frame_idx for p in out[1]] == [0, 1, 2, 3]


def test_metadata_carries_from_earlier_endpoint():
    # cls / team copied from `prev`; confidence averaged.
    a = _pt(0, 0, (0.0, 0.0, 10.0, 10.0), cls="player", conf=0.8, team=0)
    b = _pt(3, 120, (3.0, 3.0, 10.0, 10.0), cls="ball", conf=0.6, team=None)
    out = interpolate_tracks({1: [a, b]})
    # Interpolated middle frame:
    mid = out[1][1]
    assert mid.cls == "player", "cls comes from `prev`"
    assert mid.team == 0, "team falls back to prev when endpoints disagree"
    assert mid.conf == pytest.approx(0.7), "conf averaged"


def test_processes_multiple_tracks_independently():
    a1 = _pt(0, 0, (0.0, 0.0, 10.0, 10.0))
    a2 = _pt(3, 120, (3.0, 0.0, 10.0, 10.0))
    b1 = _pt(0, 0, (100.0, 100.0, 5.0, 5.0))
    b2 = _pt(10, 400, (110.0, 110.0, 5.0, 5.0))  # gap=10 > max → skip
    out = interpolate_tracks({1: [a1, a2], 2: [b1, b2]})
    assert len(out[1]) == 4, "track 1 bridged"
    assert len(out[2]) == 2, "track 2 over-gap, untouched"
