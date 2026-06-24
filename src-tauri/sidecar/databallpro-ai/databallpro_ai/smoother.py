"""Savitzky-Golay bidirectional smoother (Epic 4 Sprint 4, T23a).

Runs AFTER a full job's detections have been gathered — the bidirectional
filter is acausal (it looks at future samples), so streaming smoothing is
physically impossible. The Sprint 3 pipeline emits raw rows tagged
`source='ai-raw'` while the job is running; this module produces a
SmoothedTrackBatch payload the Rust consumer UPDATEs back into
`tracking_frames` with `source='ai'`.

Why SavGol over EMA/Kalman:
    EMA introduces a half-window phase lag (bbox appears to "trail" the
    player). Kalman smoothers fix that but are heavier than we need given
    we already have the whole sequence in memory. SavGol is a sliding-window
    polynomial fit — phase-preserving, ~30 LOC of dependency.

Per spec D-H2H3: window_length=11, polyorder=3. Tracks shorter than the
window degrade gracefully to a mean filter (so a 4-frame ball glimpse
still gets *some* denoising rather than throwing ValueError).
"""

from __future__ import annotations

import logging
from collections.abc import Iterable
from dataclasses import dataclass

LOGGER = logging.getLogger("databallpro-ai.smoother")

SAVGOL_WINDOW = 11
SAVGOL_POLYORDER = 3


@dataclass
class TrackPoint:
    """One frame in a single track's history."""

    frame_idx: int
    ts_ms: int
    cls: str
    bbox: tuple[float, float, float, float]  # x, y, w, h in source pixels
    conf: float
    team: int | None


@dataclass
class SmoothedPoint(TrackPoint):
    """Same shape as TrackPoint, with bbox replaced by smoothed values.
    Carries the original frame_idx/ts_ms so the Rust UPDATE can locate the
    row to overwrite."""


def smooth_tracks(tracks: dict[int, list[TrackPoint]]) -> dict[int, list[SmoothedPoint]]:
    """For each track_id, run a Savitzky-Golay filter over bbox_u/v/w/h.

    The filter applies per-coordinate independently — there's no joint
    smoothing across (x, y) because bbox shape is small enough that
    cross-coordinate covariance is dominated by detector noise rather than
    real motion correlation.
    """
    try:
        import numpy as np  # type: ignore[import-not-found]
        from scipy.signal import savgol_filter  # type: ignore[import-not-found]
    except ImportError as exc:  # pragma: no cover - install issue
        raise RuntimeError(f"smoother requires numpy + scipy: {exc}") from exc

    out: dict[int, list[SmoothedPoint]] = {}
    for track_id, points in tracks.items():
        if not points:
            continue
        # Sort by frame_idx for safety — pipeline orders them, but a future
        # interpolator merge could reshuffle.
        ordered = sorted(points, key=lambda p: p.frame_idx)

        u = np.asarray([p.bbox[0] for p in ordered], dtype=np.float64)
        v = np.asarray([p.bbox[1] for p in ordered], dtype=np.float64)
        w = np.asarray([p.bbox[2] for p in ordered], dtype=np.float64)
        h = np.asarray([p.bbox[3] for p in ordered], dtype=np.float64)

        if len(ordered) >= SAVGOL_WINDOW:
            u = savgol_filter(u, SAVGOL_WINDOW, SAVGOL_POLYORDER, mode="nearest")
            v = savgol_filter(v, SAVGOL_WINDOW, SAVGOL_POLYORDER, mode="nearest")
            w = savgol_filter(w, SAVGOL_WINDOW, SAVGOL_POLYORDER, mode="nearest")
            h = savgol_filter(h, SAVGOL_WINDOW, SAVGOL_POLYORDER, mode="nearest")
        elif len(ordered) >= 2:
            # Short track: simple mean is more stable than savgol with
            # tiny window_length, and still removes single-frame outliers.
            u = _running_mean(u, k=min(3, len(ordered)))
            v = _running_mean(v, k=min(3, len(ordered)))
            w = _running_mean(w, k=min(3, len(ordered)))
            h = _running_mean(h, k=min(3, len(ordered)))
        # Single-point tracks are passed through unchanged.

        out[track_id] = [
            SmoothedPoint(
                frame_idx=p.frame_idx,
                ts_ms=p.ts_ms,
                cls=p.cls,
                bbox=(float(u[i]), float(v[i]), float(w[i]), float(h[i])),
                conf=p.conf,
                team=p.team,
            )
            for i, p in enumerate(ordered)
        ]
    return out


def smoothed_batch_message(job_id: str, tracks: dict[int, list[SmoothedPoint]]) -> dict:
    """Serialize a smoothed-track set into the wire payload Rust expects.

    NOTE: SmoothedTrack and SmoothedTrackPoint structs on the Rust side use
    `#[serde(rename_all = "camelCase")]`, so inner-struct fields must be
    camelCase. The outer envelope (op / job_id / tracks) stays snake_case —
    it's an inline enum variant under SidecarMessage's snake_case rename."""
    return {
        "op": "smoothed_track_batch",
        "job_id": job_id,
        "tracks": [
            {
                "trackId": track_id,
                "points": [
                    {
                        "frameIdx": p.frame_idx,
                        "tsMs": p.ts_ms,
                        "cls": p.cls,
                        "bbox": list(p.bbox),
                        "conf": p.conf,
                        "team": p.team,
                    }
                    for p in points
                ],
            }
            for track_id, points in tracks.items()
        ],
    }


def _running_mean(arr, k: int):
    """Cheap centered running mean — works for any length ≥1."""
    import numpy as np  # type: ignore[import-not-found]

    if k <= 1 or len(arr) < 2:
        return arr
    out = np.copy(arr)
    half = k // 2
    for i in range(len(arr)):
        lo = max(0, i - half)
        hi = min(len(arr), i + half + 1)
        out[i] = arr[lo:hi].mean()
    return out


def gather_tracks(detections_per_frame: Iterable[tuple[int, int, list]]) -> dict[int, list[TrackPoint]]:
    """Helper used by the pipeline to convert per-frame TrackedDetection
    lists into the per-track structure smooth_tracks() expects.

    `detections_per_frame` yields `(frame_idx, ts_ms, [TrackedDetection])`.
    Detections without a track_id (e.g. ball flickers) are dropped — there's
    no temporal continuity to smooth over."""
    tracks: dict[int, list[TrackPoint]] = {}
    for frame_idx, ts_ms, detections in detections_per_frame:
        for det in detections:
            if det.track_id is None:
                continue
            tracks.setdefault(det.track_id, []).append(
                TrackPoint(
                    frame_idx=frame_idx,
                    ts_ms=ts_ms,
                    cls=det.cls,
                    bbox=det.bbox_xywh,
                    conf=det.conf,
                    team=det.team,
                )
            )
    return tracks
