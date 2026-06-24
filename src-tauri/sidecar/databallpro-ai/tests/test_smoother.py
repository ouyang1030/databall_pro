"""Tests for the Savitzky-Golay bbox smoother.

Covers the three branches:
  1. Long track (≥ window) → savgol_filter applied per-coordinate.
  2. Short track (2..window-1) → running-mean fallback.
  3. Singleton → passed through unchanged.

Also covers the wire-message shape (camelCase per-point fields) since
the Rust side asserts that exact serialization.
"""

from __future__ import annotations

import numpy as np
import pytest

from databallpro_ai.smoother import (
    SAVGOL_WINDOW,
    SmoothedPoint,
    TrackPoint,
    gather_tracks,
    smooth_tracks,
    smoothed_batch_message,
)


def _pt(frame_idx: int, ts_ms: int, x: float, y: float = 0.0) -> TrackPoint:
    return TrackPoint(
        frame_idx=frame_idx,
        ts_ms=ts_ms,
        cls="player",
        bbox=(x, y, 10.0, 30.0),
        conf=0.9,
        team=0,
    )


def test_smooth_singleton_passes_through():
    point = _pt(0, 0, 100.0)
    out = smooth_tracks({1: [point]})
    assert 1 in out
    assert len(out[1]) == 1
    # Bbox identical (just wrapped in SmoothedPoint).
    assert out[1][0].bbox == point.bbox


def test_smooth_short_track_uses_running_mean():
    # 3 points (< SAVGOL_WINDOW=11) → running mean branch.
    raw = [_pt(i, i * 40, x=100.0 + i * 5.0) for i in range(3)]
    out = smooth_tracks({1: raw})
    assert len(out[1]) == 3
    # Middle point should be the mean of [100, 105, 110] = 105.
    assert out[1][1].bbox[0] == pytest.approx(105.0, abs=1e-6)


def test_smooth_long_track_applies_savgol():
    # 20 points zig-zagging ±1 m around a 0 mean — savgol should pull
    # the smoothed series back toward the trend (≈0).
    raw = []
    for i in range(20):
        x = 1.0 if i % 2 == 0 else -1.0
        raw.append(_pt(i, i * 40, x=x))
    out = smooth_tracks({1: raw})
    smoothed_xs = np.array([p.bbox[0] for p in out[1]])
    # Original signal: stdev ≈ 1.  Smoothed: should be much smaller.
    assert smoothed_xs.std() < 1.0


def test_smooth_preserves_frame_idx_and_metadata():
    raw = [_pt(i, i * 40, x=10.0 * i) for i in range(SAVGOL_WINDOW + 2)]
    raw[3] = TrackPoint(
        frame_idx=raw[3].frame_idx,
        ts_ms=raw[3].ts_ms,
        cls="ball",  # different cls
        bbox=raw[3].bbox,
        conf=0.42,
        team=None,
    )
    out = smooth_tracks({1: raw})
    # frame_idx and ts_ms must round-trip exactly.
    assert [p.frame_idx for p in out[1]] == [p.frame_idx for p in raw]
    assert [p.ts_ms for p in out[1]] == [p.ts_ms for p in raw]
    # Per-point cls / team / conf preserved.
    assert out[1][3].cls == "ball"
    assert out[1][3].conf == pytest.approx(0.42)
    assert out[1][3].team is None


def test_smooth_skips_empty_track():
    assert smooth_tracks({1: []}) == {}


def test_smooth_sorts_unordered_points_by_frame_idx():
    # Pass two points in reverse order — output must be frame-ascending.
    raw = [_pt(5, 200, x=50.0), _pt(2, 80, x=20.0)]
    out = smooth_tracks({1: raw})
    assert [p.frame_idx for p in out[1]] == [2, 5]


def test_smoothed_batch_message_shape():
    sm = SmoothedPoint(
        frame_idx=10,
        ts_ms=400,
        cls="player",
        bbox=(100.5, 200.25, 11.0, 33.0),
        conf=0.88,
        team=1,
    )
    msg = smoothed_batch_message("job-123", {7: [sm]})
    assert msg["op"] == "smoothed_track_batch"
    assert msg["job_id"] == "job-123"
    assert len(msg["tracks"]) == 1
    track = msg["tracks"][0]
    assert track["trackId"] == 7
    pt = track["points"][0]
    # camelCase per-point fields (Rust deserialization contract).
    assert pt["frameIdx"] == 10
    assert pt["tsMs"] == 400
    assert pt["cls"] == "player"
    assert pt["bbox"] == [100.5, 200.25, 11.0, 33.0]
    assert pt["conf"] == pytest.approx(0.88)
    assert pt["team"] == 1


def test_smoothed_batch_message_handles_empty_track_set():
    msg = smoothed_batch_message("job-x", {})
    assert msg["tracks"] == []


# ─── gather_tracks ──────────────────────────────────────────────────────────


def test_gather_tracks_groups_by_track_id_across_frames():
    # Detection shape: object with .track_id, .cls, .bbox_xywh, .conf, .team.
    from databallpro_ai.tracker import TrackedDetection

    det = lambda tid, cls="player", conf=0.9: TrackedDetection(
        cls=cls,
        bbox_xywh=(0.0, 0.0, 10.0, 30.0),
        conf=conf,
        track_id=tid,
        team=0,
    )

    frames = [
        (0, 0, [det(1), det(2)]),
        (1, 40, [det(1)]),
        (2, 80, [det(2), det(1)]),
    ]
    tracks = gather_tracks(frames)
    assert set(tracks.keys()) == {1, 2}
    assert len(tracks[1]) == 3
    assert len(tracks[2]) == 2
    # frame_idx + ts_ms preserved.
    assert [p.frame_idx for p in tracks[1]] == [0, 1, 2]
    assert [p.ts_ms for p in tracks[1]] == [0, 40, 80]


def test_gather_tracks_skips_untracked_detections():
    from databallpro_ai.tracker import TrackedDetection

    frames = [
        (
            0,
            0,
            [
                TrackedDetection(
                    cls="ball",
                    bbox_xywh=(0, 0, 5, 5),
                    conf=0.5,
                    track_id=None,  # untracked
                    team=None,
                )
            ],
        )
    ]
    assert gather_tracks(frames) == {}
