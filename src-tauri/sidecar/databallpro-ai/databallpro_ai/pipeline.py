"""Job pipeline orchestrator (Epic 4 Sprint 3, T20).

Runs the end-to-end VideoSource → detector → tracker → checkpoint chain in a
background thread so the main IPC loop can still process cancel / new-job
messages while a tracking job runs.

Concurrency model:
    main thread           — reads stdin, dispatches start_job / cancel
    pipeline thread       — runs the chain, calls `emit_message(msg)` for
                            every Progress / FrameBatch / Checkpoint /
                            BackendBenchmark / Error message it produces.

`emit_message` is supplied by main.py and is responsible for thread-safe
stdout writes. That keeps all IPC framing isolated in main.py and lets us
unit-test pipeline.py with a mock emitter.
"""

from __future__ import annotations

import logging
import os
import threading
from dataclasses import dataclass
from typing import Callable

from .checkpoint import CheckpointBatcher
from .detector import Calibration, FootballDetector
from .interpolator import interpolate_tracks
from .smoother import gather_tracks, smooth_tracks, smoothed_batch_message
from .tracker import FootballTracker
from .video_io import VideoSource

LOGGER = logging.getLogger("databallpro-ai.pipeline")

Emitter = Callable[[dict], None]

# Detector model resolution. Env var wins so QA can swap in a new ONNX
# without touching the bundle; otherwise we use the model shipped under
# the sidecar package's `models/` directory.
MODEL_ENV_VAR = "DATABALLPRO_AI_DETECTOR_MODEL"
DEFAULT_MODEL_RELATIVE = "models/best_stg2.onnx"

PROGRESS_EVERY_N_FRAMES = 30          # ~1 progress event per second of source
SANITY_CHECK_FRAMES = 5


class RecoverableAiTrackingError(Exception):
    """Pipeline failure that the user can fix by re-trying with
    different settings (e.g. lower the confidence threshold, refine
    the calibration).  Surfaced to the frontend with `recoverable=True`
    so the UI can offer a "Retry" / "Re-calibrate" CTA.

    Examples: sanity check failed (too few detections in the first 5
    frames), all detections filtered out by ROI mask, calibration
    homography degenerate.
    """


class FatalAiTrackingError(Exception):
    """Pipeline failure that won't be fixed by a retry — the user
    needs to take action outside the job (re-install the model, free
    disk, switch ONNX provider).  Surfaced with `recoverable=False`.

    Examples: model file missing / corrupted, ONNX provider load
    failed on every backend, video file unreadable.
    """


@dataclass
class JobRequest:
    """Mirror of the StartJob protocol message that runs in pipeline thread."""

    job_id: str
    video_path: str
    calibration: Calibration
    frame_skip: int


class PipelineRunner:
    """One-job runner. Construct on start_job; call `run()` from a thread;
    `cancel()` is safe to call from main thread."""

    def __init__(self, request: JobRequest, emit: Emitter) -> None:
        self.request = request
        self.emit = emit
        self._cancel = threading.Event()

    def cancel(self) -> None:
        self._cancel.set()

    def is_cancelled(self) -> bool:
        return self._cancel.is_set()

    def run(self) -> None:
        """Execute the full pipeline. Catches and reports exceptions as
        protocol Error messages so the thread always exits cleanly.

        Distinguishes recoverable failures (the user can retry with
        different inputs) from fatal ones (the environment is broken).
        The frontend reads `recoverable` to decide between a "Retry"
        and "Re-calibrate / Reinstall" CTA.
        """
        try:
            self._run_inner()
        except RecoverableAiTrackingError as exc:
            LOGGER.warning(
                "pipeline job %s recoverable failure: %s",
                self.request.job_id,
                exc,
            )
            self.emit(
                {
                    "op": "error",
                    "job_id": self.request.job_id,
                    "message": str(exc),
                    "recoverable": True,
                }
            )
        except FatalAiTrackingError as exc:
            LOGGER.exception("pipeline job %s fatal failure", self.request.job_id)
            self.emit(
                {
                    "op": "error",
                    "job_id": self.request.job_id,
                    "message": f"AI tracking failed: {exc}",
                    "recoverable": False,
                }
            )
        except Exception as exc:  # noqa: BLE001 — unknown exception type → fatal
            LOGGER.exception(
                "pipeline job %s unexpected failure", self.request.job_id
            )
            self.emit(
                {
                    "op": "error",
                    "job_id": self.request.job_id,
                    "message": f"AI tracking failed: {exc}",
                    "recoverable": False,
                }
            )

    def _run_inner(self) -> None:
        from .backend import backend_benchmark_message, load_session_cached

        # Model load is fatal — a missing / corrupted ONNX file isn't
        # something the user can "Retry" past.  Surface as FatalAiTrackingError
        # so the frontend can prompt for a reinstall instead of a retry.
        model_path = self._resolve_model_path()
        if not os.path.exists(model_path):
            raise FatalAiTrackingError(
                f"AI tracking model not found at {model_path}. "
                f"Reinstall the app or set {MODEL_ENV_VAR} to override the path."
            )
        try:
            # Cached: first job pays the ~1.7s ORT+CoreML warmup, every
            # subsequent job in the same sidecar process gets it for free.
            session, backend_info = load_session_cached(model_path)
        except Exception as exc:
            raise FatalAiTrackingError(
                f"failed to load AI tracking model ({model_path}): {exc}"
            ) from exc
        self.emit(backend_benchmark_message(backend_info))

        detector = FootballDetector(session, self.request.calibration)
        batcher = CheckpointBatcher(self.request.job_id)

        # Collect every tracked detection so we can run a post-pass smoother
        # once iter_frames drains. SavGol is bidirectional → requires the
        # full sequence; streaming smoothing is physically impossible (F36).
        all_frames: list[tuple[int, int, list]] = []

        with VideoSource(self.request.video_path) as video:
            info = video.codec_info()
            tracker = FootballTracker(self.request.calibration, fps=info.fps)
            total_frames_estimate = max(
                int(info.total_frames / max(self.request.frame_skip, 1)),
                0,
            )

            sanity_buffer: list[list] = []
            for frame in video.iter_frames(self.request.frame_skip):
                if self._cancel.is_set():
                    LOGGER.info("job %s cancelled", self.request.job_id)
                    break
                # Pass `scale` so detector returns boxes in source-space
                # pixels — the coordinate system the calibration polygon,
                # homography matrix, and frontend `videoEl.videoWidth/Height`
                # all share. Without this, boxes are stuck in the downscaled
                # processed-frame space and the frontend renders halos at
                # ~56% of their true position.
                detections = detector.detect(
                    frame.image_bgr, scale=frame.scale, ts_ms=frame.ts_ms
                )
                tracked = tracker.update(detections, frame.ts_ms)
                all_frames.append((frame.index, frame.ts_ms, tracked))

                if len(sanity_buffer) < SANITY_CHECK_FRAMES:
                    sanity_buffer.append(detections)
                    if len(sanity_buffer) == SANITY_CHECK_FRAMES:
                        report = detector.sanity_check(sanity_buffer)
                        if report["mean_count"] < 5 or report["mean_conf"] < 0.4:
                            # Recoverable: user can adjust calibration / try
                            # a clearer clip and re-run.  Raise so the `run`
                            # outer catch routes through the standard
                            # error-message path; the previous behaviour
                            # emitted the failure inline AND kept processing
                            # frames, leaving the UI in an inconsistent
                            # "error but still running" state.
                            raise RecoverableAiTrackingError(
                                f"low-confidence sanity check failed: "
                                f"mean_count={report['mean_count']:.1f} "
                                f"mean_conf={report['mean_conf']:.2f}"
                            )

                for msg in batcher.add(frame.index, frame.ts_ms, tracked):
                    self.emit(msg)

                if frame.index % PROGRESS_EVERY_N_FRAMES == 0:
                    self.emit(
                        {
                            "op": "progress",
                            "job_id": self.request.job_id,
                            "current_frame": frame.index,
                            "total_frames": total_frames_estimate,
                        }
                    )

            # End-of-stream: drain whatever's left.
            for msg in batcher.flush():
                self.emit(msg)

        # Post-job smoother: produces SmoothedTrackBatch that Rust UPDATEs
        # back over the ai-raw rows. Wrapped so a smoother crash (e.g. OOM)
        # leaves the raw rows intact for a later Re-smooth retry instead of
        # killing the whole job.
        if not self._cancel.is_set() and all_frames:
            try:
                tracks = gather_tracks(all_frames)
                if tracks:
                    # Densify before smoothing — SavGol's window is in
                    # samples, so dense series gives much tighter smoothing.
                    densified = interpolate_tracks(tracks)
                    smoothed = smooth_tracks(densified)
                    self.emit(smoothed_batch_message(self.request.job_id, smoothed))
            except Exception as exc:  # noqa: BLE001 — wrap any smoother failure
                # Caught locally (not raised) because the rest of the
                # pipeline already succeeded — ai-raw rows are persisted,
                # the user can hit "Re-smooth" without re-running tracking.
                # Same recoverable=True payload the outer catch would emit.
                LOGGER.exception("smoother failed for job %s", self.request.job_id)
                self.emit(
                    {
                        "op": "error",
                        "job_id": self.request.job_id,
                        "message": (
                            f"smoother failed (ai-raw rows kept for Re-smooth): {exc}"
                        ),
                        "recoverable": True,
                    }
                )

        # Final progress + JobComplete so Rust knows to clear queue slot.
        if not self._cancel.is_set():
            total = batcher._last_frame_idx + 1 if batcher._last_frame_idx >= 0 else 0
            self.emit(
                {
                    "op": "progress",
                    "job_id": self.request.job_id,
                    "current_frame": total,
                    "total_frames": total,
                }
            )
            from .protocol import job_complete

            self.emit(job_complete(self.request.job_id, total))

    def _resolve_model_path(self) -> str:
        override = os.environ.get(MODEL_ENV_VAR)
        if override:
            return override
        here = os.path.dirname(os.path.abspath(__file__))
        return os.path.normpath(os.path.join(here, "..", DEFAULT_MODEL_RELATIVE))


def calibration_from_message(payload: dict) -> Calibration:
    """Convert the wire-form CalibrationPayload (camelCase JSON keys) into
    the Calibration dataclass the detector expects.

    Both `homography` and `inverse_homography` come over as flat 9-element
    lists in row-major order — already the format Calibration uses."""
    # Optional time-keyed keyframes (moving camera). Each is {timeMs, pointsPixel}
    # — the 4 pitch-corner pixels at that time. Sorted by time, stored as nested
    # tuples so the frozen Calibration stays hashable. Absent / single ⇒ static.
    raw_kf = payload.get("keyframes") or []
    keyframes = tuple(
        (
            int(kf["timeMs"]),
            tuple((float(p[0]), float(p[1])) for p in kf["pointsPixel"]),
        )
        for kf in sorted(raw_kf, key=lambda k: k["timeMs"])
    )
    return Calibration(
        points_pixel=[list(p) for p in payload["pointsPixel"]],
        homography=list(payload["homography"]),
        inverse_homography=list(payload["inverseHomography"]),
        field_corners=[list(p) for p in payload["fieldCorners"]],
        keyframes=keyframes,
    )
