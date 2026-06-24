"""Pipeline orchestrator + error-classification tests.

Two angles:
  - Direct unit tests on `PipelineRunner.run()`'s outer try/except,
    using mocked sub-systems to force each error path deterministically.
  - End-to-end smoke that exercises `_resolve_model_path` + the missing-
    model branch with the real filesystem (a tempdir override).

Goal is to make sure `RecoverableAiTrackingError` and
`FatalAiTrackingError` actually surface as `recoverable=True` /
`recoverable=False` IPC messages instead of getting swallowed.
"""

from __future__ import annotations

import os
from unittest.mock import patch

import pytest

from databallpro_ai.detector import Calibration
from databallpro_ai.pipeline import (
    FatalAiTrackingError,
    JobRequest,
    MODEL_ENV_VAR,
    PipelineRunner,
    RecoverableAiTrackingError,
)


def _calibration() -> Calibration:
    """Identity calibration good enough for tests that don't actually
    project anything — none of these tests reach the detector."""
    h = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]
    corners = [[0.0, 0.0], [105.0, 0.0], [105.0, 68.0], [0.0, 68.0]]
    points = [[0.0, 0.0], [1920.0, 0.0], [1920.0, 1080.0], [0.0, 1080.0]]
    return Calibration(
        points_pixel=points,
        homography=h,
        inverse_homography=h,
        field_corners=corners,
    )


def _request(model_override: str | None = None) -> tuple[JobRequest, list[dict]]:
    """Build a JobRequest + an emitter that captures messages into a list."""
    emitted: list[dict] = []
    req = JobRequest(
        job_id="job-test",
        video_path=model_override or "/no/such/video.mp4",
        calibration=_calibration(),
        frame_skip=1,
    )
    return req, emitted


# ─── error-path routing ─────────────────────────────────────────────────────


def test_recoverable_error_surfaces_as_recoverable_true():
    """`RecoverableAiTrackingError` raised anywhere in `_run_inner` lands
    on the IPC as `{"op": "error", "recoverable": True}`."""
    req, emitted = _request()
    runner = PipelineRunner(req, emit=emitted.append)
    with patch.object(
        runner,
        "_run_inner",
        side_effect=RecoverableAiTrackingError("bad calibration"),
    ):
        runner.run()
    assert len(emitted) == 1
    msg = emitted[0]
    assert msg["op"] == "error"
    assert msg["job_id"] == "job-test"
    assert msg["recoverable"] is True
    assert "bad calibration" in msg["message"]


def test_fatal_error_surfaces_as_recoverable_false():
    """Same shape as above but `recoverable=False` so the frontend
    surfaces a reinstall-style CTA instead of a retry."""
    req, emitted = _request()
    runner = PipelineRunner(req, emit=emitted.append)
    with patch.object(
        runner,
        "_run_inner",
        side_effect=FatalAiTrackingError("model corrupted"),
    ):
        runner.run()
    assert len(emitted) == 1
    msg = emitted[0]
    assert msg["op"] == "error"
    assert msg["recoverable"] is False
    assert "model corrupted" in msg["message"]


def test_unknown_exception_is_treated_as_fatal():
    """Defensive: a bug that raises e.g. ValueError shouldn't trick
    the frontend into offering a retry that will keep failing."""
    req, emitted = _request()
    runner = PipelineRunner(req, emit=emitted.append)
    with patch.object(
        runner, "_run_inner", side_effect=ValueError("unexpected")
    ):
        runner.run()
    assert len(emitted) == 1
    assert emitted[0]["recoverable"] is False


def test_successful_run_emits_no_error():
    """No exception → no error message.  The success-path messages
    (frame_batch, checkpoint, progress, job_complete) come from
    `_run_inner`, which we mock out here."""
    req, emitted = _request()
    runner = PipelineRunner(req, emit=emitted.append)
    with patch.object(runner, "_run_inner", return_value=None):
        runner.run()
    assert emitted == []


# ─── model resolution ─────────────────────────────────────────────────────


def test_missing_model_raises_fatal(tmp_path, monkeypatch):
    """Override the model env var to a non-existent path and confirm
    the run produces a fatal-flavoured error."""
    monkeypatch.setenv(MODEL_ENV_VAR, str(tmp_path / "missing.onnx"))
    req, emitted = _request()
    runner = PipelineRunner(req, emit=emitted.append)
    runner.run()  # _run_inner is real here; should fail at model check
    assert len(emitted) == 1
    msg = emitted[0]
    assert msg["op"] == "error"
    assert msg["recoverable"] is False
    assert "model not found" in msg["message"].lower()
    # Hint at the env var override so users can recover.
    assert MODEL_ENV_VAR in msg["message"]


def test_resolve_model_path_uses_env_override(monkeypatch):
    """`_resolve_model_path` returns the env var verbatim when set, so
    QA can drop in a custom ONNX without rebuilding."""
    monkeypatch.setenv(MODEL_ENV_VAR, "/custom/model.onnx")
    req, _ = _request()
    runner = PipelineRunner(req, emit=lambda _: None)
    assert runner._resolve_model_path() == "/custom/model.onnx"


def test_resolve_model_path_falls_back_to_default(monkeypatch):
    monkeypatch.delenv(MODEL_ENV_VAR, raising=False)
    req, _ = _request()
    runner = PipelineRunner(req, emit=lambda _: None)
    resolved = runner._resolve_model_path()
    # Default lives next to the sidecar package under models/.
    assert "models" in resolved
    assert resolved.endswith(".onnx")


# ─── cancellation ─────────────────────────────────────────────────────


def test_cancel_is_idempotent_and_observable():
    """`cancel()` flips a flag the pipeline body checks per frame.
    Lock-in test so future refactors don't accidentally drop it."""
    req, _ = _request()
    runner = PipelineRunner(req, emit=lambda _: None)
    assert not runner.is_cancelled()
    runner.cancel()
    assert runner.is_cancelled()
    runner.cancel()  # idempotent
    assert runner.is_cancelled()


# ─── error class identity ─────────────────────────────────────────────


def test_error_classes_are_distinct_exception_subclasses():
    """Locks in the type contract — the run() outer catch differentiates
    between them, so they must NOT be each other's superclass."""
    assert issubclass(RecoverableAiTrackingError, Exception)
    assert issubclass(FatalAiTrackingError, Exception)
    assert not issubclass(RecoverableAiTrackingError, FatalAiTrackingError)
    assert not issubclass(FatalAiTrackingError, RecoverableAiTrackingError)


# ─── env-var sanity ─────────────────────────────────────────────────


def test_model_env_var_constant_matches_documentation():
    """If anyone renames the env var, the README + sidecar docs need to
    change in lock-step.  Lock the public string here."""
    assert MODEL_ENV_VAR == "DATABALLPRO_AI_DETECTOR_MODEL"
