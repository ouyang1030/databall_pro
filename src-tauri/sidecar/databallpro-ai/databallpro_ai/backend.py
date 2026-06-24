"""ONNX Runtime backend selection + warmup benchmark (Epic 4 Sprint 3, T16).

Picks the best available execution provider for this machine and returns a
loaded `InferenceSession` plus a 1-frame benchmark result. The benchmark
result is forwarded to the Rust host as a `BackendBenchmark` message so the
UI can show "running on CoreML @ 28 fps" (and Sprint 6 can adjust the bundle
on Intel macOS / DirectML-less Windows).

Priority order, in line with spec D-D5:
    macOS arm64 → CoreMLExecutionProvider → CPUExecutionProvider
    Windows + nvidia-smi → CUDAExecutionProvider → DmlExecutionProvider → CPU
    Windows w/o CUDA → DmlExecutionProvider → CPU
    Linux / fallback → CPUExecutionProvider

The selection is *available-providers aware* — we never request a provider
that the installed onnxruntime wheel doesn't ship, otherwise ORT panics on
session construction.
"""

from __future__ import annotations

import logging
import platform
import shutil
import subprocess
import time
from dataclasses import dataclass
from typing import Any

import numpy as np

LOGGER = logging.getLogger("databallpro-ai.backend")

# Provider names exactly as ORT spells them — typos here turn into silent
# CPU fallbacks because ORT just skips unknown providers.
COREML = "CoreMLExecutionProvider"
CUDA = "CUDAExecutionProvider"
DML = "DmlExecutionProvider"
CPU = "CPUExecutionProvider"

# CoreML provider options. The default `NeuralNetwork` format (Apple's
# legacy CoreML container) cannot run several ops the rfdetr ≥ 1.7 export
# emits (notably the deformable-attention path) — sessions construct fine
# but `Run()` fails with "Unable to compute the prediction" at the first
# CoreML subgraph. `MLProgram` is the newer (macOS 13+) format with much
# wider op support; `ALL` lets CoreML pick between CPU / GPU / Apple
# Neural Engine per op (~3× faster than CPU-only fallback on M-series).
_COREML_OPTIONS = {
    "ModelFormat": "MLProgram",
    "MLComputeUnits": "ALL",
}


@dataclass(frozen=True)
class BackendInfo:
    """Result of picking + warming up an execution provider."""

    provider: str
    fps: float
    warmup_ms: float


# Module-level cache: ONNX session compilation + CoreML graph warmup costs
# ~1.7s. Without this, every clip switch in the auto-tracking pipeline
# pays that cost again — the dominant fixed overhead of a new job.
_session_cache: dict[str, tuple[Any, "BackendInfo"]] = {}


def _has_nvidia_gpu() -> bool:
    """Detect an Nvidia GPU presence by probing `nvidia-smi`. Cheap and
    cross-platform — driver problems / missing CUDA toolkit still surface as
    a non-zero exit, so we treat any failure as "no usable Nvidia GPU."""
    if shutil.which("nvidia-smi") is None:
        return False
    try:
        result = subprocess.run(
            ["nvidia-smi", "-L"],
            capture_output=True,
            text=True,
            timeout=2,
        )
        return result.returncode == 0 and "GPU" in result.stdout
    except (subprocess.TimeoutExpired, FileNotFoundError, OSError):
        return False


def pick_providers(available: list[str] | None = None) -> list[str]:
    """Return ORT providers in priority order for the current host.

    `available` lets callers (and tests) inject a fake provider list instead
    of querying onnxruntime. Whatever is returned must be a subset of
    `available` so InferenceSession construction never fails on unknown
    providers."""
    if available is None:
        import onnxruntime as ort

        available = list(ort.get_available_providers())

    system = platform.system()
    machine = platform.machine().lower()

    ranked: list[str] = []
    if system == "Darwin" and machine in {"arm64", "aarch64"}:
        ranked = [COREML, CPU]
    elif system == "Windows":
        if _has_nvidia_gpu():
            ranked = [CUDA, DML, CPU]
        else:
            ranked = [DML, CPU]
    else:
        ranked = [CPU]

    # Filter against what ORT actually has installed. CPU is always present
    # in the official wheel, so the fallback is guaranteed.
    return [p for p in ranked if p in available]


def benchmark(session: Any, iterations: int = 5) -> float:
    """Run a single dummy forward pass and return measured FPS.

    The feed is built from `session.get_inputs()` so it auto-adapts to any
    model schema: single-input YOLO, multi-input RF-DETR (images +
    orig_target_sizes), 640 vs 1280, future heads — no code changes needed.
    Purely a throughput / latency probe; correctness lives in detector tests.
    """
    feed = _build_dummy_feed(session)
    # 3-iter warmup so CoreML / TensorRT can spin up the compiled graph.
    for _ in range(3):
        session.run(None, feed)
    start = time.perf_counter()
    for _ in range(iterations):
        session.run(None, feed)
    elapsed = time.perf_counter() - start
    return iterations / elapsed if elapsed > 0 else 0.0


def _build_dummy_feed(session: Any) -> dict[str, np.ndarray]:
    """Build a zero-valued feed matching every declared input. Dynamic dims
    (string symbols like 'N' or 0/None) pin to 1. RF-DETR's
    `orig_target_sizes` gets non-zero values so the in-graph box-rescale
    head doesn't divide by zero — value is arbitrary for a throughput probe.
    """
    feed: dict[str, np.ndarray] = {}
    for inp in session.get_inputs():
        shape = [d if isinstance(d, int) and d > 0 else 1 for d in inp.shape]
        dtype = _np_dtype_from_onnx(inp.type)
        if inp.name == "orig_target_sizes" and dtype == np.int64:
            arr = np.full(shape, 640, dtype=dtype)
        else:
            arr = np.zeros(shape, dtype=dtype)
        feed[inp.name] = arr
    return feed


def _np_dtype_from_onnx(type_str: str) -> np.dtype:
    """Map ORT's stringified input type back to a numpy dtype.
    Example inputs: 'tensor(float)', 'tensor(int64)', 'tensor(uint8)'."""
    if "float16" in type_str:
        return np.dtype(np.float16)
    if "float" in type_str:
        return np.dtype(np.float32)
    if "int64" in type_str:
        return np.dtype(np.int64)
    if "int32" in type_str:
        return np.dtype(np.int32)
    if "uint8" in type_str:
        return np.dtype(np.uint8)
    return np.dtype(np.float32)


def _build_provider_spec(provider: str) -> list:
    """Build the providers list passed to `ort.InferenceSession`.

    For CoreML, we pass a `(name, options)` tuple so MLProgram mode kicks
    in (legacy NeuralNetwork format fails on rfdetr exports). For other
    providers, a plain string is enough. CPU is always appended as a
    per-node runtime fallback — ORT silently routes any node the primary
    provider rejects through CPU instead of failing the whole graph.
    """
    if provider == CPU:
        return [CPU]
    if provider == COREML:
        return [(COREML, _COREML_OPTIONS), CPU]
    return [provider, CPU]


def load_session(model_path: str, providers: list[str] | None = None) -> tuple[Any, BackendInfo]:
    """Load an ONNX model with the best available provider and return both
    the session and a benchmark snapshot. Raises ValueError if no provider
    can construct a session — usually means a corrupt model file."""
    import onnxruntime as ort

    if providers is None:
        providers = pick_providers()
    if not providers:
        raise RuntimeError("no usable ONNX execution provider on this host")

    options = ort.SessionOptions()
    # Silence ORT banners; we already configured ORT_LOGGING_LEVEL=3 via env
    # but the C++ session ignores env for some warning channels.
    options.log_severity_level = 3
    options.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

    last_err: Exception | None = None
    for provider in providers:
        provider_spec = _build_provider_spec(provider)
        # Wrap BOTH construction AND benchmark in the try — CoreML/DML can
        # accept a graph at construction time but fail to compute at
        # runtime (e.g. when the model uses ops they only partially
        # support). Without wrapping benchmark, a provider that fails at
        # runtime took down the whole sidecar instead of falling through
        # to CPU. Observed on rfdetr ≥ 1.7 exports + CoreMLExecutionProvider.
        try:
            session = ort.InferenceSession(
                model_path,
                sess_options=options,
                providers=provider_spec,
            )
            warmup_start = time.perf_counter()
            fps = benchmark(session)
            warmup_ms = (time.perf_counter() - warmup_start) * 1000.0
        except Exception as exc:  # noqa: BLE001 — ORT raises many concrete types
            LOGGER.warning("provider %s failed (load or benchmark): %s", provider, exc)
            last_err = exc
            continue

        LOGGER.info(
            "loaded ONNX session on %s — %.1f fps (warmup %.0f ms)",
            provider,
            fps,
            warmup_ms,
        )
        return session, BackendInfo(provider=provider, fps=fps, warmup_ms=warmup_ms)

    raise RuntimeError(f"all providers failed: {providers!r}") from last_err


def load_session_cached(
    model_path: str, providers: list[str] | None = None
) -> tuple[Any, BackendInfo]:
    """Memoized `load_session`. Subsequent calls with the same `model_path`
    return the warmed session in O(1) instead of re-paying ~1.7s.
    `providers` only affects behavior on cache miss; once a session is
    cached for a path, that provider sticks until process exit."""
    cached = _session_cache.get(model_path)
    if cached is not None:
        return cached
    result = load_session(model_path, providers)
    _session_cache[model_path] = result
    return result


def backend_benchmark_message(info: BackendInfo) -> dict[str, object]:
    """Serialize a BackendInfo into the wire format Rust expects."""
    return {
        "op": "backend_benchmark",
        "provider": info.provider,
        "fps": float(info.fps),
    }
