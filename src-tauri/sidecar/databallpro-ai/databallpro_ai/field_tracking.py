"""Per-frame field-calibration runner.

Drives `auto_calibrate.iter_clip_calibrations` over a whole clip and streams the
results to the Rust host as `field_track_batch` / `field_track_progress` /
`field_track_complete` messages. Runs on a background thread (so the sidecar's
main loop stays free to read a `cancel`) and checks a cancel flag between
frames. Duck-types the `PipelineRunner` interface (`request.job_id`, `cancel()`,
`is_cancelled()`, `run()`) so it can share main.py's single-active-job slot.
"""

from __future__ import annotations

import logging
import threading

from .auto_calibrate import iter_clip_calibrations
from .protocol import error

LOGGER = logging.getLogger("databallpro-ai.field_tracking")

# Frames per streamed batch. Small enough that the overlay starts updating
# early; large enough to amortise the per-message msgpack + DB-transaction cost.
_BATCH = 12


def _frame_to_wire(time_ms, result) -> dict:
    """One `FieldTrackFrame` as the Rust host expects it on the msgpack wire.

    Keys MUST be camelCase: Rust's `FieldTrackFrame` is
    `#[serde(rename_all = "camelCase")]` like every other standalone struct
    (cf. the detection path's frameIdx/tsMs/trackId). Sending snake_case made
    every batch fail to decode ("missing field timeMs") so the whole track was
    silently dropped and the overlay never updated."""
    return {
        "timeMs": int(time_ms),
        "pointsPixel": [[float(p[0]), float(p[1])] for p in result.points_pixel],
        "correspondences": (
            [
                [float(c[0]), float(c[1]), float(c[2]), float(c[3])]
                for c in result.correspondences
            ]
            if result.correspondences
            else None
        ),
        "confidence": float(result.confidence),
    }


def _estimate_total_sampled_frames(video_path: str, frame_step: int) -> int:
    """Best-effort count of frames this pass will emit (total video frames //
    frame_step) so the UI can show a percentage instead of a raw counter.
    Returns 0 when it can't be determined (UI falls back to the frame count)."""
    try:
        import av  # type: ignore[import-not-found]
    except ImportError:
        return 0
    try:
        with av.open(video_path) as container:
            if not container.streams.video:
                return 0
            stream = container.streams.video[0]
            rate = float(stream.average_rate) if stream.average_rate else 0.0
            n = int(stream.frames or 0)
            if n <= 0 and stream.duration and stream.time_base and rate > 0:
                n = int(float(stream.duration * stream.time_base) * rate)
            if n <= 0 and container.duration and rate > 0:
                n = int((container.duration / 1_000_000.0) * rate)
            if n <= 0:
                return 0
            return max(1, n // max(1, frame_step))
    except Exception:  # noqa: BLE001 — a metadata probe must never break the pass
        return 0


class _Req:
    __slots__ = ("job_id",)

    def __init__(self, job_id: str) -> None:
        self.job_id = job_id


class FieldTrackRunner:
    def __init__(self, *, job_id: str, video_path: str, frame_step: int, emit) -> None:
        self.request = _Req(job_id)
        self.video_path = video_path
        self.frame_step = max(1, int(frame_step))
        self._emit = emit
        self._cancelled = threading.Event()

    def cancel(self) -> None:
        self._cancelled.set()

    def is_cancelled(self) -> bool:
        return self._cancelled.is_set()

    def run(self) -> None:
        job_id = self.request.job_id
        batch: list[dict] = []
        count = 0
        total = _estimate_total_sampled_frames(self.video_path, self.frame_step)

        def flush() -> None:
            nonlocal batch
            if batch:
                self._emit({"op": "field_track_batch", "job_id": job_id, "frames": batch})
                batch = []

        try:
            for time_ms, result in iter_clip_calibrations(
                self.video_path, frame_step=self.frame_step
            ):
                if self.is_cancelled():
                    break
                count += 1
                if result is not None:
                    batch.append(_frame_to_wire(time_ms, result))
                if len(batch) >= _BATCH:
                    flush()
                self._emit(
                    {
                        "op": "field_track_progress",
                        "job_id": job_id,
                        "current_frame": count,
                        "total_frames": total,
                    }
                )
            flush()
            self._emit(
                {"op": "field_track_complete", "job_id": job_id, "total_frames": count}
            )
        except Exception as exc:  # noqa: BLE001 — surface as a typed error, never crash the loop
            LOGGER.warning("field tracking failed: %s", exc)
            self._emit(error(f"field tracking failed: {exc}", recoverable=True, job_id=job_id))
