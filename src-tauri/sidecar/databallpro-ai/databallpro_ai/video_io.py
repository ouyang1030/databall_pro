"""PyAV video source with frame skipping + 4K downscale (Epic 4 Sprint 3, T17).

The downscale is the single biggest perf lever — a 4K frame is 4× the pixels
of 1080p, and modern football detectors don't gain real accuracy past 1080p
for player-sized targets. Ball recall does suffer at very low res, so we cap
the *minor axis* at `target_max_dim` rather than blindly forcing 1080p.

Frame skipping is applied at decode level — we still decode every packet
(PyAV doesn't expose hardware seek by frame for most codecs) but only yield
every Nth decoded frame. At `frame_skip=3` that means ~10 fps from a 30 fps
source, which is enough for visually smooth tracking after Sprint 4's
interpolation hook.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from typing import Iterator

LOGGER = logging.getLogger("databallpro-ai.video_io")

# Cap the long axis at 1920 — matches the model training pipeline
# (1920×1080 → straight resize to 1280×1280). Setting this lower (e.g. 1080)
# inserts an extra y-direction stretch between training and inference, which
# distorts the model's learned aspect-ratio prior and produces pole-shaped
# bboxes ~2× too tall. Larger inputs (1440p / 4K) still get downscaled to
# 1920-on-long-axis before the model sees them.
DEFAULT_TARGET_MAX_DIM = 1920


class UnsupportedCodecError(RuntimeError):
    """Raised when PyAV opens the container but no video stream is usable."""


@dataclass(frozen=True)
class CodecInfo:
    """Subset of stream metadata the detector + UI care about."""

    width: int
    height: int
    fps: float
    duration_seconds: float
    codec_name: str
    total_frames: int


@dataclass(frozen=True)
class Frame:
    """A decoded frame ready for the detector.

    `index` is the *output* index (after frame_skip) so checkpoint code can
    map back to wall-clock time via `ts_ms`. `scale` is `original_dim /
    processed_dim` — multiply detector bbox by it to get bbox in the
    original-resolution pixel space, which is what the calibration
    homography expects.
    """

    index: int
    ts_ms: int
    image_bgr: "object"  # numpy array; typed as object to avoid hard numpy import at type-check
    scale: float


class VideoSource:
    """Wraps a PyAV container so the orchestrator can iterate frames with
    frame skipping + downscale in one place. Designed for sequential reads
    only — random seek is out of scope for v2.0."""

    def __init__(
        self,
        path: str,
        target_max_dim: int = DEFAULT_TARGET_MAX_DIM,
    ) -> None:
        try:
            import av  # type: ignore[import-not-found]
        except ImportError as exc:  # pragma: no cover - dev env install issue
            raise RuntimeError(f"PyAV is required for VideoSource: {exc}") from exc

        self._av = av
        self._path = path
        self._target_max_dim = max(360, target_max_dim)
        self._container = av.open(path)
        if not self._container.streams.video:
            self._container.close()
            raise UnsupportedCodecError(f"no video stream in {path}")

        self._stream = self._container.streams.video[0]
        # AUTO lets PyAV pick a worker count based on CPU; cheap win on
        # multi-core macs / Windows. Some codecs are single-threaded and
        # will just ignore this — no harm.
        self._stream.thread_type = "AUTO"

        original_w = int(self._stream.codec_context.width or 0)
        original_h = int(self._stream.codec_context.height or 0)
        if original_w <= 0 or original_h <= 0:
            self._container.close()
            raise UnsupportedCodecError(f"could not read dimensions of {path}")

        # Long axis cap — preserves aspect ratio while making sure both
        # dimensions stay manageable for the detector.
        long_axis = max(original_w, original_h)
        self._scale = long_axis / self._target_max_dim if long_axis > self._target_max_dim else 1.0
        self._processed_w = int(round(original_w / self._scale))
        self._processed_h = int(round(original_h / self._scale))

        avg_rate = self._stream.average_rate
        fps = float(avg_rate) if avg_rate else 30.0
        duration = float(self._stream.duration or 0) * float(self._stream.time_base or 1.0 / 30.0)
        total = int(self._stream.frames or round(fps * duration))

        self._info = CodecInfo(
            width=self._processed_w,
            height=self._processed_h,
            fps=fps,
            duration_seconds=duration,
            codec_name=str(self._stream.codec_context.name or "unknown"),
            total_frames=total,
        )

    def codec_info(self) -> CodecInfo:
        return self._info

    def close(self) -> None:
        if self._container is not None:
            try:
                self._container.close()
            finally:
                self._container = None  # type: ignore[assignment]

    def __enter__(self) -> "VideoSource":
        return self

    def __exit__(self, *_exc: object) -> None:
        self.close()

    def iter_frames(self, frame_skip: int = 3) -> Iterator[Frame]:
        """Yield every `frame_skip`-th decoded frame as BGR numpy array.

        Empty stream → empty iterator (no exception); the orchestrator
        treats zero-frame jobs as success with empty output.
        """
        if frame_skip < 1:
            frame_skip = 1
        import numpy as np

        try:
            import cv2  # type: ignore[import-not-found]
        except ImportError as exc:  # pragma: no cover
            raise RuntimeError(f"opencv-python-headless required: {exc}") from exc

        time_base = float(self._stream.time_base) if self._stream.time_base else 1.0 / max(
            self._info.fps, 1.0
        )

        decoded_idx = 0
        output_idx = 0
        for frame in self._container.decode(self._stream):
            if decoded_idx % frame_skip != 0:
                decoded_idx += 1
                continue

            arr = frame.to_ndarray(format="bgr24")
            if self._scale != 1.0:
                arr = cv2.resize(
                    arr,
                    (self._processed_w, self._processed_h),
                    interpolation=cv2.INTER_AREA,
                )

            ts_seconds = (
                float(frame.pts) * time_base
                if frame.pts is not None
                else decoded_idx / max(self._info.fps, 1.0)
            )
            ts_ms = int(round(ts_seconds * 1000.0))

            yield Frame(
                index=output_idx,
                ts_ms=ts_ms,
                image_bgr=np.ascontiguousarray(arr),
                scale=self._scale,
            )
            decoded_idx += 1
            output_idx += 1
