"""Streaming checkpoint batcher (Epic 4 Sprint 3, T20).

Collects tracked detections frame-by-frame and emits a `FrameBatch`
message every `batch_size` frames, immediately followed by a `Checkpoint`
message so the Rust host can commit the DuckDB rows + advance the
ai_tracking_checkpoint marker atomically.

The batcher does NOT do the writing itself — `flush()` returns a list of
messages the caller writes to stdout. This keeps the IPC framing isolated
in one place (`pipeline.py`).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable

from .tracker import TrackedDetection

DEFAULT_BATCH_SIZE = 300  # ~10 s at 30 fps


@dataclass(frozen=True)
class BatchedFrame:
    frame_idx: int
    ts_ms: int
    detections: list[TrackedDetection]


class CheckpointBatcher:
    def __init__(self, job_id: str, batch_size: int = DEFAULT_BATCH_SIZE) -> None:
        self.job_id = job_id
        self.batch_size = max(1, batch_size)
        self._buffer: list[BatchedFrame] = []
        self._last_frame_idx: int = -1
        self._last_ts_ms: int = 0

    def add(self, frame_idx: int, ts_ms: int, detections: list[TrackedDetection]) -> list[dict]:
        """Append a frame. Returns the messages to send (empty list when
        the batch isn't full yet)."""
        self._buffer.append(BatchedFrame(frame_idx, ts_ms, detections))
        self._last_frame_idx = frame_idx
        self._last_ts_ms = ts_ms
        if len(self._buffer) >= self.batch_size:
            return self.flush()
        return []

    def flush(self) -> list[dict]:
        """Drain the buffer and produce FrameBatch + Checkpoint messages.

        Empty buffer → empty list (nothing to flush at end-of-stream)."""
        if not self._buffer:
            return []
        msgs = [
            self._frame_batch_message(self._buffer),
            self._checkpoint_message(),
        ]
        self._buffer = []
        return msgs

    def _frame_batch_message(self, frames: Iterable[BatchedFrame]) -> dict:
        # Naming note: inner-struct field names use camelCase to match Rust's
        # `#[serde(rename_all = "camelCase")]` on TrackedFrame /
        # TrackedDetection. The enum-level "op" / "job_id" / "frames" stays
        # snake_case (SidecarMessage uses `rename_all = "snake_case"` for
        # inline variant fields). The mismatched casing is correct — verify
        # with the camel_case_rename_rejects_snake_case_payload Rust test
        # before changing either side.
        #
        # Filter rule: drop detections without a track_id. They have no
        # downstream value (no trajectory continuity for halo / heatmap /
        # speed) and the DuckDB persistence path drops them too — keeping
        # them in the live wire format only would desync live overlays vs
        # replayed DB data. See duckdb.rs::insert_ai_frames.
        return {
            "op": "frame_batch",
            "job_id": self.job_id,
            "frames": [
                {
                    "frameIdx": frame.frame_idx,
                    "tsMs": frame.ts_ms,
                    "detections": [
                        {
                            "trackId": det.track_id,
                            "cls": det.cls,
                            "bbox": list(det.bbox_xywh),
                            "conf": det.conf,
                            "team": det.team,
                        }
                        for det in frame.detections
                        if det.track_id is not None
                    ],
                }
                for frame in frames
            ],
        }

    def _checkpoint_message(self) -> dict:
        return {
            "op": "checkpoint",
            "job_id": self.job_id,
            "last_frame": self._last_frame_idx,
        }
