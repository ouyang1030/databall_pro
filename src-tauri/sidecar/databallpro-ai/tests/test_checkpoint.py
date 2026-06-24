"""Tests for CheckpointBatcher — the streaming buffer that flushes
FrameBatch + Checkpoint message pairs to the Rust host.

The Rust side relies on the wire-message shape (camelCase per-detection
fields, the implicit pairing of frame_batch immediately before its
checkpoint, the drop-untracked filter).  These tests pin all three.
"""

from __future__ import annotations

import pytest

from databallpro_ai.checkpoint import CheckpointBatcher, DEFAULT_BATCH_SIZE
from databallpro_ai.tracker import TrackedDetection


def _det(track_id: int | None, cls: str = "player") -> TrackedDetection:
    return TrackedDetection(
        cls=cls,
        bbox_xywh=(10.0, 20.0, 30.0, 60.0),
        conf=0.85,
        track_id=track_id,
        team=0 if track_id is not None else None,
    )


def test_add_buffers_until_batch_size_then_flushes():
    b = CheckpointBatcher("job-A", batch_size=3)
    assert b.add(0, 0, [_det(1)]) == []
    assert b.add(1, 40, [_det(1)]) == []
    # Third frame triggers a flush.
    msgs = b.add(2, 80, [_det(1)])
    assert len(msgs) == 2
    assert msgs[0]["op"] == "frame_batch"
    assert msgs[1]["op"] == "checkpoint"


def test_flush_returns_empty_list_when_buffer_empty():
    b = CheckpointBatcher("job-B")
    assert b.flush() == []


def test_flush_after_partial_buffer_produces_pair():
    b = CheckpointBatcher("job-C", batch_size=5)
    b.add(0, 0, [_det(1)])
    b.add(1, 40, [_det(2)])
    msgs = b.flush()
    assert len(msgs) == 2
    assert msgs[0]["op"] == "frame_batch"
    assert msgs[1]["op"] == "checkpoint"
    # Checkpoint reports the LAST frame index seen.
    assert msgs[1]["last_frame"] == 1


def test_frame_batch_message_uses_camelcase_detection_fields():
    b = CheckpointBatcher("job-D", batch_size=1)
    msgs = b.add(7, 280, [_det(42)])
    fb = msgs[0]
    assert fb["op"] == "frame_batch"
    assert fb["job_id"] == "job-D"
    assert len(fb["frames"]) == 1
    frame = fb["frames"][0]
    assert frame["frameIdx"] == 7
    assert frame["tsMs"] == 280
    assert len(frame["detections"]) == 1
    det = frame["detections"][0]
    # camelCase per Rust serde rename_all.
    assert det["trackId"] == 42
    assert det["cls"] == "player"
    assert det["bbox"] == [10.0, 20.0, 30.0, 60.0]
    assert det["conf"] == pytest.approx(0.85)
    assert det["team"] == 0


def test_drops_detections_without_track_id():
    # Untracked detections have no downstream value and would collide on
    # the (project_id, frame_id, player_id) PK during persistence.
    b = CheckpointBatcher("job-E", batch_size=1)
    msgs = b.add(0, 0, [_det(None, cls="ball"), _det(5)])
    frame = msgs[0]["frames"][0]
    # Only the track_id=5 detection survives.
    assert len(frame["detections"]) == 1
    assert frame["detections"][0]["trackId"] == 5


def test_clears_buffer_after_flush():
    b = CheckpointBatcher("job-F", batch_size=10)
    b.add(0, 0, [_det(1)])
    b.flush()
    # Buffer should be empty — a subsequent flush yields nothing.
    assert b.flush() == []


def test_checkpoint_tracks_last_added_frame_not_max():
    # Pipeline can emit frames out of order if a future interpolator
    # merges them, but checkpoint should reflect what was *added* last
    # (the actual processing cursor).
    b = CheckpointBatcher("job-G", batch_size=3)
    msgs = b.add(0, 0, [_det(1)])
    msgs += b.add(10, 400, [_det(1)])
    msgs += b.add(5, 200, [_det(1)])  # triggers flush at batch=3
    cp = next(m for m in msgs if m["op"] == "checkpoint")
    assert cp["last_frame"] == 5


def test_default_batch_size_is_module_constant():
    # Lock-in: changing DEFAULT_BATCH_SIZE affects perf at the boundary
    # between IPC overhead and checkpoint granularity.
    b = CheckpointBatcher("job-H")
    assert b.batch_size == DEFAULT_BATCH_SIZE


def test_batch_size_clamped_to_at_least_one():
    # Defensive: pipeline should never construct with 0, but guard anyway.
    b = CheckpointBatcher("job-I", batch_size=0)
    assert b.batch_size == 1
