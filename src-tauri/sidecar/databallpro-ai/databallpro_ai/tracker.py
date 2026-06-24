"""ByteTrack wrapper with calibration-aware speed sanity (Epic 4 Sprint 3, T19).

We use `supervision.ByteTrack` as-is for the heavy lifting (Kalman prediction
+ two-stage association). On top we add one post-filter:

    If a track's bbox bottom-center moves > MAX_PLAYER_SPEED_MS between
    consecutive *kept* frames (after projecting through the calibration
    homography to meters), drop the new assignment and let ByteTrack open a
    new track for it.

That single rule catches the ID-switch cases F#4 / F#7 flagged — most
ByteTrack failures are "ID jumps to a faster-moving distant player." A
proper metric-Kalman state space (spec's Easy → Hard ladder) is deferred to
Sprint 4 if measurements show this sanity filter isn't enough.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

import numpy as np

from .detector import Detection, _apply_h

LOGGER = logging.getLogger("databallpro-ai.tracker")

# Physiologically reasonable upper bound for sprinting players (~10.6 m/s for
# Usain Bolt; 11 m/s gives some headroom for camera jitter projection error).
MAX_PLAYER_SPEED_MS = 11.0
# Ball can fly much faster, so we relax the cap for ball class (free-kicks
# routinely exceed 30 m/s, but tracker associations for ball are best-effort
# anyway — ball mostly gets re-assigned every frame).
MAX_BALL_SPEED_MS = 40.0


@dataclass(frozen=True)
class TrackedDetection:
    """Detection plus a stable track_id (when the tracker assigned one)."""

    cls: str
    bbox_xywh: tuple[float, float, float, float]
    conf: float
    track_id: int | None = None
    team: int | None = None


class FootballTracker:
    """Wraps supervision.ByteTrack with the speed sanity post-filter.

    Internal state:
        _last_meters: track_id → (timestamp_ms, field_x, field_y)
            Used by the speed sanity filter for the *next* frame.
    """

    def __init__(self, calibration, fps: float = 30.0) -> None:
        try:
            from supervision import ByteTrack  # type: ignore[import-not-found]
        except ImportError as exc:  # pragma: no cover - install issue
            raise RuntimeError(f"supervision required: {exc}") from exc

        self._byte = ByteTrack(
            track_activation_threshold=0.45,
            lost_track_buffer=int(max(fps, 1.0)),  # ~1 s of "lost but recoverable"
            minimum_matching_threshold=0.8,
            frame_rate=int(max(fps, 1.0)),
        )
        self._calibration = calibration
        self._last_meters: dict[int, tuple[int, float, float]] = {}

    def update(self, detections: list[Detection], ts_ms: int) -> list[TrackedDetection]:
        """Run one frame through ByteTrack and apply the speed sanity filter.

        Returns one TrackedDetection per input Detection (preserved order),
        with `track_id` populated where ByteTrack agreed AND the speed
        sanity check passed.
        """
        if not detections:
            return []

        sv_dets = _to_supervision(detections)
        tracked = self._byte.update_with_detections(sv_dets)

        out: list[TrackedDetection] = []
        accepted_state: dict[int, tuple[int, float, float]] = {}

        for src, (bbox_xyxy, conf, _cls_id, track_id) in zip(
            detections,
            _iter_supervision(tracked),
        ):
            tid: int | None = int(track_id) if track_id is not None else None
            if tid is not None and not self._speed_ok(src, bbox_xyxy, ts_ms, tid):
                # Force a new identity by dropping the assignment — the next
                # frame will either bind the next free id or stay unassigned.
                tid = None
            if tid is not None:
                bottom_center = (
                    bbox_xyxy[0] + (bbox_xyxy[2] - bbox_xyxy[0]) / 2.0,
                    bbox_xyxy[3],
                )
                fx, fy = _apply_h(self._calibration.homography_at(ts_ms), bottom_center)
                accepted_state[tid] = (ts_ms, fx, fy)
            out.append(
                TrackedDetection(
                    cls=src.cls,
                    bbox_xywh=src.bbox_xywh,
                    conf=src.conf,
                    track_id=tid,
                )
            )

        # Forget tracks that didn't pass through this frame — keeps the
        # state map bounded under long ball-only stretches.
        self._last_meters = accepted_state
        return out

    def _speed_ok(
        self,
        det: Detection,
        bbox_xyxy: tuple[float, float, float, float],
        ts_ms: int,
        track_id: int,
    ) -> bool:
        prior = self._last_meters.get(track_id)
        if prior is None:
            return True
        prior_ts, prior_fx, prior_fy = prior
        dt = (ts_ms - prior_ts) / 1000.0
        if dt <= 0:
            return True
        bottom_center = (
            bbox_xyxy[0] + (bbox_xyxy[2] - bbox_xyxy[0]) / 2.0,
            bbox_xyxy[3],
        )
        fx, fy = _apply_h(self._calibration.homography_at(ts_ms), bottom_center)
        speed = ((fx - prior_fx) ** 2 + (fy - prior_fy) ** 2) ** 0.5 / dt
        cap = MAX_BALL_SPEED_MS if det.cls == "ball" else MAX_PLAYER_SPEED_MS
        if speed > cap:
            LOGGER.debug(
                "rejecting track %s for %s — speed %.1f m/s > cap %.1f",
                track_id,
                det.cls,
                speed,
                cap,
            )
            return False
        return True


# ─── supervision interop ──────────────────────────────────────────────────


def _to_supervision(detections: list[Detection]):
    """Convert our Detection list into supervision.Detections."""
    from supervision import Detections  # type: ignore[import-not-found]

    xyxy = np.zeros((len(detections), 4), dtype=np.float32)
    confs = np.zeros(len(detections), dtype=np.float32)
    class_ids = np.zeros(len(detections), dtype=np.int32)
    for i, det in enumerate(detections):
        x, y, w, h = det.bbox_xywh
        xyxy[i] = [x, y, x + w, y + h]
        confs[i] = det.conf
        # Map cls string back to id via fixed order — matches detector.CLASS_NAMES.
        from .detector import CLASS_NAMES

        class_ids[i] = CLASS_NAMES.index(det.cls) if det.cls in CLASS_NAMES else 0
    return Detections(xyxy=xyxy, confidence=confs, class_id=class_ids)


def _iter_supervision(tracked):
    """Yield (xyxy, conf, class_id, tracker_id) tuples in the order of the
    input Detections. supervision keeps the per-row order identical to
    the input, so a parallel zip is safe."""
    xyxy = tracked.xyxy
    confs = tracked.confidence if tracked.confidence is not None else np.zeros(len(xyxy))
    class_ids = tracked.class_id if tracked.class_id is not None else np.zeros(len(xyxy))
    tracker_ids = tracked.tracker_id
    for i in range(len(xyxy)):
        row = xyxy[i]
        bbox = (float(row[0]), float(row[1]), float(row[2]), float(row[3]))
        tid = None if tracker_ids is None else (int(tracker_ids[i]) if tracker_ids[i] is not None else None)
        yield bbox, float(confs[i]), int(class_ids[i]), tid
