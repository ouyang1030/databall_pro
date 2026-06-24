"""Databallpro AI sidecar entry point."""

from __future__ import annotations

import logging
import os
import sys
import threading
import time

os.environ.setdefault("ORT_LOGGING_LEVEL", "3")
os.environ.setdefault("ORT_DISABLE_ALL_BANNERS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("MKL_DISABLE_FAST_MM", "1")
os.environ.setdefault("OPENCV_LOG_LEVEL", "ERROR")
os.environ.setdefault("OPENCV_VIDEOIO_DEBUG", "0")
os.environ.setdefault("AV_LOG_LEVEL", "error")
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "3")
os.environ.setdefault("PYTHONUNBUFFERED", "1")

_binary_stdout = os.fdopen(os.dup(1), "wb", buffering=0)
_stdout_lock = threading.Lock()
sys.stdout = open(os.devnull, "w", encoding="utf-8")
sys.stderr = sys.__stderr__

from databallpro_ai import PROTOCOL_VERSION  # noqa: E402
from databallpro_ai.ipc import read_frame, write_frame  # noqa: E402
from databallpro_ai.pipeline import (  # noqa: E402
    JobRequest,
    PipelineRunner,
    calibration_from_message,
)
from databallpro_ai.protocol import error, handshake_ack, scene_cut_result  # noqa: E402

logging.basicConfig(stream=sys.__stderr__, level=logging.INFO)
LOGGER = logging.getLogger("databallpro-ai")
PARENT_PID = int(os.environ.get("DATABALLPRO_PARENT_PID", "0") or "0")

# Single-active-job invariant: matches Rust SidecarJobQueue.start_next_if_idle.
_active_runner: PipelineRunner | None = None
_active_thread: threading.Thread | None = None
_active_lock = threading.Lock()


def emit(message: dict) -> None:
    """Thread-safe stdout write. Used by the pipeline thread to send
    Progress / FrameBatch / Checkpoint without racing the main loop on
    write order or partial-frame writes."""
    with _stdout_lock:
        write_frame(_binary_stdout, message)


def parent_watchdog() -> None:
    if PARENT_PID <= 0:
        return
    while True:
        time.sleep(5)
        try:
            if sys.platform == "win32":
                import ctypes

                process_query_limited_information = 0x1000
                handle = ctypes.windll.kernel32.OpenProcess(
                    process_query_limited_information, False, PARENT_PID
                )
                if not handle:
                    os._exit(0)
                ctypes.windll.kernel32.CloseHandle(handle)
            else:
                os.kill(PARENT_PID, 0)
        except (OSError, ProcessLookupError):
            os._exit(0)


def apply_resource_limits() -> None:
    if sys.platform == "win32":
        return
    try:
        import resource

        mem_cap = 8 * 1024**3
        resource.setrlimit(resource.RLIMIT_AS, (mem_cap, mem_cap))
    except Exception as exc:  # pragma: no cover - best effort platform guard
        LOGGER.debug("resource limit setup skipped: %s", exc)


def _start_job(message: dict) -> dict | None:
    """Spawn a PipelineRunner in a background thread.

    Returns an error reply only when we can't even *start* the job (already
    running, malformed calibration). Once the thread is up, errors and
    progress flow through the pipeline's `emit` callback instead."""
    global _active_runner, _active_thread

    job_id = str(message.get("job_id") or "")
    video_path = str(message.get("video_path") or "")
    frame_skip = int(message.get("frame_skip") or 3)
    calibration_payload = message.get("calibration") or {}

    if not job_id or not video_path:
        return error("start_job missing job_id or video_path", recoverable=False, job_id=job_id)

    try:
        calibration = calibration_from_message(calibration_payload)
    except (KeyError, TypeError, ValueError) as exc:
        return error(f"invalid calibration payload: {exc}", recoverable=False, job_id=job_id)

    # Drain a prior CANCELLED runner before refusing. Without this, the
    # user's "switch video while sidecar is warming up" workflow always
    # raced: cleanup sends Cancel(A) → flag set on T_A → new StartJob(B)
    # arrives while T_A is still finishing warmup → is_alive() True →
    # we falsely return "already running". The Rust side already wrapped
    # this in a queue, so by the time StartJob(B) arrives we know the
    # caller intends to replace, not double-run.
    with _active_lock:
        prior_runner = _active_runner
        prior_thread = _active_thread
    if (
        prior_runner is not None
        and prior_thread is not None
        and prior_thread.is_alive()
        and prior_runner.is_cancelled()
    ):
        prior_thread.join(timeout=10.0)
        if prior_thread.is_alive():
            LOGGER.warning(
                "prior cancelled job %s did not exit within 10s; refusing new start",
                prior_runner.request.job_id,
            )

    with _active_lock:
        if _active_runner is not None and _active_thread is not None and _active_thread.is_alive():
            return error("another AI tracking job is already running", recoverable=True, job_id=job_id)

        runner = PipelineRunner(
            JobRequest(
                job_id=job_id,
                video_path=video_path,
                calibration=calibration,
                frame_skip=max(1, frame_skip),
            ),
            emit=emit,
        )

        def _runner_thread() -> None:
            try:
                runner.run()
            finally:
                with _active_lock:
                    global _active_runner, _active_thread
                    _active_runner = None
                    _active_thread = None

        thread = threading.Thread(target=_runner_thread, name=f"ai-job-{job_id}", daemon=True)
        _active_runner = runner
        _active_thread = thread
        thread.start()

    # Initial progress so the UI shows something immediately while the
    # detector warms up on first inference.
    return {
        "op": "progress",
        "job_id": job_id,
        "current_frame": 0,
        "total_frames": 0,
    }


def _start_field_tracking(message: dict) -> dict | None:
    """Spawn a per-frame FieldTrackRunner on the shared single-job slot.

    Mirrors `_start_job`: errors that prevent *starting* are returned inline;
    once the thread is up, progress / batches / errors flow through `emit`."""
    global _active_runner, _active_thread

    job_id = str(message.get("job_id") or "")
    video_path = str(message.get("video_path") or "")
    frame_step = int(message.get("frame_step") or 1)

    if not job_id or not video_path:
        return error(
            "start_field_tracking missing job_id or video_path",
            recoverable=False,
            job_id=job_id,
        )

    from databallpro_ai.field_tracking import FieldTrackRunner

    # Drain a prior CANCELLED runner before refusing (same race as _start_job).
    with _active_lock:
        prior_runner = _active_runner
        prior_thread = _active_thread
    if (
        prior_runner is not None
        and prior_thread is not None
        and prior_thread.is_alive()
        and prior_runner.is_cancelled()
    ):
        prior_thread.join(timeout=10.0)

    with _active_lock:
        if _active_runner is not None and _active_thread is not None and _active_thread.is_alive():
            return error("another job is already running", recoverable=True, job_id=job_id)

        runner = FieldTrackRunner(
            job_id=job_id,
            video_path=video_path,
            frame_step=frame_step,
            emit=emit,
        )

        def _runner_thread() -> None:
            try:
                runner.run()
            finally:
                with _active_lock:
                    global _active_runner, _active_thread
                    _active_runner = None
                    _active_thread = None

        thread = threading.Thread(
            target=_runner_thread, name=f"field-track-{job_id}", daemon=True
        )
        _active_runner = runner
        _active_thread = thread
        thread.start()

    return {
        "op": "field_track_progress",
        "job_id": job_id,
        "current_frame": 0,
        "total_frames": 0,
    }


def _cancel_job(message: dict) -> None:
    job_id = str(message.get("job_id") or "")
    with _active_lock:
        if _active_runner is not None and (not job_id or _active_runner.request.job_id == job_id):
            _active_runner.cancel()


def handle_message(message: dict[str, object]) -> dict[str, object] | None:
    op = message.get("op")
    if op == "handshake":
        protocol_version = message.get("protocol_version")
        if protocol_version != PROTOCOL_VERSION:
            return error(
                f"protocol mismatch: expected {PROTOCOL_VERSION}, got {protocol_version}",
                recoverable=False,
            )
        return handshake_ack()
    if op == "bye":
        return None
    if op == "cancel":
        _cancel_job(message)
        return None
    if op == "start_job":
        return _start_job(message)
    if op == "start_field_tracking":
        return _start_field_tracking(message)
    if op == "detect_scene_cuts":
        request_id = str(message.get("request_id") or "")
        video_path = str(message.get("video_path") or "")
        threshold = float(message.get("threshold") or 0.4)
        try:
            # Lazy import so the sidecar still boots when PyAV / OpenCV are
            # missing (unit-test rigs install only msgpack); the error then
            # bubbles up as a typed protocol error.
            from databallpro_ai.scene_cut import detect_scene_cuts

            cuts = detect_scene_cuts(video_path, threshold=threshold)
        except Exception as exc:  # pragma: no cover - I/O dependent
            LOGGER.warning("detect_scene_cuts failed: %s", exc)
            return error(f"scene cut detection failed: {exc}", recoverable=True)
        return scene_cut_result(request_id, cuts)
    if op == "auto_calibrate":
        request_id = str(message.get("request_id") or "")
        video_path = str(message.get("video_path") or "")
        time_ms = int(message.get("time_ms") or 0)
        seed_quad = message.get("seed_points_pixel")
        try:
            from databallpro_ai.auto_calibrate import (
                auto_calibrate_field,
                auto_calibrate_result_message,
            )

            result = auto_calibrate_field(
                video_path, time_ms=time_ms, seed_quad=seed_quad
            )
        except Exception as exc:  # pragma: no cover - I/O dependent
            LOGGER.warning("auto_calibrate failed: %s", exc)
            return error(f"auto-calibration failed: {exc}", recoverable=True)
        return auto_calibrate_result_message(request_id, result)
    return error(f"unsupported op: {op}")


def main() -> int:
    apply_resource_limits()
    threading.Thread(target=parent_watchdog, daemon=True).start()
    stdin = sys.stdin.buffer
    while True:
        message = read_frame(stdin)
        if message is None:
            return 0
        response = handle_message(message)
        if response is not None:
            emit(response)


if __name__ == "__main__":
    raise SystemExit(main())
