"""ONNX backend selection tests.

Cover the provider-priority ladder per host without actually loading
any models — `pick_providers` accepts an `available` list so we can
test platform-conditional logic with `monkeypatch`-able `platform.*`
and a mocked `_has_nvidia_gpu`.

Also covers the dummy-feed builder (used by the warmup benchmark) so
the I/O shape contract with future ONNX exports stays honest.
"""

from __future__ import annotations

from unittest.mock import patch

import numpy as np
import pytest

from databallpro_ai.backend import (
    BackendInfo,
    COREML,
    CPU,
    CUDA,
    DML,
    _build_dummy_feed,
    _np_dtype_from_onnx,
    backend_benchmark_message,
    pick_providers,
)


# ─── pick_providers — host-specific ladder ────────────────────────────


def test_macos_arm64_prefers_coreml_over_cpu(monkeypatch):
    monkeypatch.setattr("databallpro_ai.backend.platform.system", lambda: "Darwin")
    monkeypatch.setattr(
        "databallpro_ai.backend.platform.machine", lambda: "arm64"
    )
    assert pick_providers([COREML, CPU]) == [COREML, CPU]


def test_macos_x86_falls_through_to_cpu_only(monkeypatch):
    # Intel Mac — no CoreML provider in the official wheel.
    monkeypatch.setattr("databallpro_ai.backend.platform.system", lambda: "Darwin")
    monkeypatch.setattr(
        "databallpro_ai.backend.platform.machine", lambda: "x86_64"
    )
    assert pick_providers([CPU]) == [CPU]


def test_windows_with_nvidia_picks_cuda_first(monkeypatch):
    monkeypatch.setattr(
        "databallpro_ai.backend.platform.system", lambda: "Windows"
    )
    monkeypatch.setattr(
        "databallpro_ai.backend._has_nvidia_gpu", lambda: True
    )
    out = pick_providers([CUDA, DML, CPU])
    assert out == [CUDA, DML, CPU]


def test_windows_without_nvidia_skips_cuda(monkeypatch):
    monkeypatch.setattr(
        "databallpro_ai.backend.platform.system", lambda: "Windows"
    )
    monkeypatch.setattr(
        "databallpro_ai.backend._has_nvidia_gpu", lambda: False
    )
    out = pick_providers([DML, CPU])
    assert out == [DML, CPU]
    assert CUDA not in out


def test_linux_lands_on_cpu(monkeypatch):
    monkeypatch.setattr("databallpro_ai.backend.platform.system", lambda: "Linux")
    monkeypatch.setattr(
        "databallpro_ai.backend.platform.machine", lambda: "x86_64"
    )
    assert pick_providers([CPU]) == [CPU]


def test_unavailable_providers_are_filtered_out(monkeypatch):
    # macOS arm64 ranks CoreML+CPU, but if CoreML isn't installed we must
    # not return it — ORT would panic on session construction.
    monkeypatch.setattr("databallpro_ai.backend.platform.system", lambda: "Darwin")
    monkeypatch.setattr(
        "databallpro_ai.backend.platform.machine", lambda: "arm64"
    )
    assert pick_providers([CPU]) == [CPU], "CoreML missing → CPU only"


def test_empty_available_list_returns_empty(monkeypatch):
    # Degenerate: ORT reports zero providers (impossible in practice but
    # guards the dispatch logic).
    monkeypatch.setattr("databallpro_ai.backend.platform.system", lambda: "Darwin")
    monkeypatch.setattr(
        "databallpro_ai.backend.platform.machine", lambda: "arm64"
    )
    assert pick_providers([]) == []


# ─── _np_dtype_from_onnx mapping ─────────────────────────────────────


def test_np_dtype_from_onnx_maps_known_types():
    assert _np_dtype_from_onnx("tensor(float)") == np.dtype(np.float32)
    assert _np_dtype_from_onnx("tensor(float16)") == np.dtype(np.float16)
    assert _np_dtype_from_onnx("tensor(int64)") == np.dtype(np.int64)
    assert _np_dtype_from_onnx("tensor(int32)") == np.dtype(np.int32)
    assert _np_dtype_from_onnx("tensor(uint8)") == np.dtype(np.uint8)


def test_np_dtype_from_onnx_unknown_falls_back_to_float32():
    # Safety net — types we haven't shipped a mapping for should not
    # blow up the benchmark warmup.  Use a name that doesn't contain
    # any of the known substrings ('float', 'int', 'uint8').
    assert _np_dtype_from_onnx("tensor(double)") == np.dtype(np.float32)
    assert _np_dtype_from_onnx("tensor(bool)") == np.dtype(np.float32)


# ─── _build_dummy_feed — RF-DETR I/O contract ────────────────────────


class _FakeInput:
    def __init__(self, name: str, shape, type_str: str):
        self.name = name
        self.shape = shape
        self.type = type_str


class _FakeSession:
    def __init__(self, inputs):
        self._inputs = inputs

    def get_inputs(self):
        return self._inputs


def test_dummy_feed_pins_dynamic_dims_to_1():
    # Symbolic batch dim 'N' should resolve to 1, not crash.
    sess = _FakeSession(
        [_FakeInput("images", ["N", 3, 1280, 1280], "tensor(float)")]
    )
    feed = _build_dummy_feed(sess)
    assert feed["images"].shape == (1, 3, 1280, 1280)
    assert feed["images"].dtype == np.float32


def test_dummy_feed_fills_orig_target_sizes_with_640():
    # The RF-DETR head divides bbox coords by orig_target_sizes — feeding
    # zeros would NaN out the benchmark.  Lock the special-case.
    sess = _FakeSession(
        [_FakeInput("orig_target_sizes", [1, 2], "tensor(int64)")]
    )
    feed = _build_dummy_feed(sess)
    assert feed["orig_target_sizes"].dtype == np.int64
    assert np.all(feed["orig_target_sizes"] == 640)


def test_dummy_feed_zero_inits_non_special_inputs():
    sess = _FakeSession([_FakeInput("masks", [1, 64, 64], "tensor(float)")])
    feed = _build_dummy_feed(sess)
    assert np.all(feed["masks"] == 0.0)


def test_dummy_feed_handles_rf_detr_two_input_shape():
    """RF-DETR's exact contract: `images` + `orig_target_sizes`."""
    sess = _FakeSession(
        [
            _FakeInput("images", ["N", 3, 1280, 1280], "tensor(float)"),
            _FakeInput("orig_target_sizes", ["N", 2], "tensor(int64)"),
        ]
    )
    feed = _build_dummy_feed(sess)
    assert set(feed.keys()) == {"images", "orig_target_sizes"}
    assert feed["images"].shape == (1, 3, 1280, 1280)
    assert feed["orig_target_sizes"].shape == (1, 2)


# ─── backend_benchmark_message wire format ──────────────────────────


def test_backend_benchmark_message_shape():
    info = BackendInfo(provider="CoreMLExecutionProvider", fps=6.0, warmup_ms=1736.0)
    msg = backend_benchmark_message(info)
    assert msg["op"] == "backend_benchmark"
    assert msg["provider"] == "CoreMLExecutionProvider"
    assert msg["fps"] == pytest.approx(6.0)


# ─── _has_nvidia_gpu — quick probe ─────────────────────────────────


def test_has_nvidia_gpu_returns_false_when_smi_missing():
    with patch("shutil.which", return_value=None):
        from databallpro_ai.backend import _has_nvidia_gpu

        assert _has_nvidia_gpu() is False
