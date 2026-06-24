"""Scene cut detection via HSV histogram chi-square differencing (Epic 4 Sprint 2, T14).

MVP heuristic: sample one frame every ``stride`` frames, compute the HSV
histogram, compare consecutive samples with a chi-square distance and call any
ratio above ``threshold`` a cut. Reports the *timestamp* (seconds, video clock)
of each detected cut so the UI can present them directly without converting
frame indices.

Designed for the Sprint #2 warn-only flow — false positives on busy crowd
scenes are acceptable because the UI just shows a list and the user decides
whether to proceed.
"""

from __future__ import annotations

from typing import Iterable

import logging

LOGGER = logging.getLogger("databallpro-ai.scene_cut")


def detect_scene_cuts(
    video_path: str,
    threshold: float = 0.4,
    stride: int = 10,
    hist_bins: int = 32,
) -> list[float]:
    """Return timestamps (seconds) where the HSV histogram diff exceeds ``threshold``.

    Implementation uses PyAV for software decode + OpenCV for the histogram. We
    intentionally only sample every ``stride`` frames — at ~30 fps that's
    ~3 samples / second, which is enough for the warn-only MVP and keeps the
    scan time on a 90-minute match under a couple of minutes.
    """

    try:
        import av  # type: ignore[import-not-found]
        import cv2  # type: ignore[import-not-found]
        import numpy as np  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover - dev env shouldn't hit this
        raise RuntimeError(f"scene_cut requires av+cv2+numpy: {exc}") from exc

    container = av.open(video_path)
    try:
        if not container.streams.video:
            return []
        stream = container.streams.video[0]
        stream.thread_type = "AUTO"
        time_base = float(stream.time_base) if stream.time_base else 1.0 / 30.0

        prev_hist: "np.ndarray | None" = None
        prev_ts: float = 0.0
        cuts: list[float] = []
        frame_idx = 0

        for frame in container.decode(stream):
            if frame_idx % stride != 0:
                frame_idx += 1
                continue
            frame_idx += 1

            arr = frame.to_ndarray(format="bgr24")
            hsv = cv2.cvtColor(arr, cv2.COLOR_BGR2HSV)
            hist = cv2.calcHist(
                [hsv],
                [0, 1, 2],
                None,
                [hist_bins, hist_bins, hist_bins],
                [0, 180, 0, 256, 0, 256],
            )
            cv2.normalize(hist, hist, alpha=1.0, norm_type=cv2.NORM_L1)

            ts_seconds = (
                float(frame.pts) * time_base if frame.pts is not None else float(frame_idx) / 30.0
            )

            if prev_hist is not None:
                dist = float(cv2.compareHist(prev_hist, hist, cv2.HISTCMP_CHISQR_ALT))
                if dist > threshold and (ts_seconds - prev_ts) > 0.5:
                    cuts.append(round(ts_seconds, 3))
                    prev_ts = ts_seconds
            prev_hist = hist

        return cuts
    finally:
        container.close()


def detect_scene_cuts_safe(video_path: str, threshold: float = 0.4) -> dict[str, object]:
    """Wrapper that returns a structured result for the IPC bridge.

    Returns ``{"cuts": [...]}`` on success and raises on failure — the main
    loop turns the exception into a typed ``error`` message so the UI can
    surface it.
    """

    cuts = detect_scene_cuts(video_path, threshold=threshold)
    return {"cuts": cuts}


def format_cuts(cuts: Iterable[float]) -> str:
    """Pretty-print cuts (debug aid, used by tests)."""
    return ", ".join(f"{c:.2f}s" for c in cuts)
