"""Linear bbox interpolation between detected frames (Epic 4 Sprint 4, T24).

The detector runs at `frame_skip=3` to keep throughput up — that gives the
overlay ~10 detections per second on a 30 fps source. Without interpolation
the bbox would visibly stutter; this module fills the gaps via straight-line
interpolation per track before the smoother runs.

Run order in pipeline:
    detector → tracker → INTERPOLATE → SMOOTH → emit

Interpolation is *per track_id*: we look at two consecutive sampled frames
where the same track_id appears, then linearly interpolate the bbox at each
integer frame index in between. Tracks that briefly disappear (occlusion +
re-association in next sampled frame) get filled across the gap; tracks
that change identity (different track_id at the two ends) don't.
"""

from __future__ import annotations

from .smoother import TrackPoint


def interpolate_tracks(
    tracks: dict[int, list[TrackPoint]],
    max_gap_frames: int = 6,
) -> dict[int, list[TrackPoint]]:
    """Insert linearly-interpolated TrackPoints into each track at every
    integer frame between two consecutive detected frames.

    `max_gap_frames` caps how far we'll bridge — beyond ~6 frames the
    interpolation diverges from physical motion and we're better off
    letting the smoother handle the missing data via its `mode='nearest'`
    padding."""
    out: dict[int, list[TrackPoint]] = {}
    for track_id, points in tracks.items():
        if len(points) < 2:
            out[track_id] = list(points)
            continue
        ordered = sorted(points, key=lambda p: p.frame_idx)
        densified: list[TrackPoint] = [ordered[0]]
        for prev, curr in zip(ordered, ordered[1:]):
            gap = curr.frame_idx - prev.frame_idx
            if gap <= 1 or gap > max_gap_frames:
                densified.append(curr)
                continue
            ts_step = (curr.ts_ms - prev.ts_ms) / gap
            for k in range(1, gap):
                t = k / gap
                bbox = (
                    prev.bbox[0] + (curr.bbox[0] - prev.bbox[0]) * t,
                    prev.bbox[1] + (curr.bbox[1] - prev.bbox[1]) * t,
                    prev.bbox[2] + (curr.bbox[2] - prev.bbox[2]) * t,
                    prev.bbox[3] + (curr.bbox[3] - prev.bbox[3]) * t,
                )
                # Carry the earlier endpoint's class / team — they're stable
                # across short gaps by construction (same track_id).
                densified.append(
                    TrackPoint(
                        frame_idx=prev.frame_idx + k,
                        ts_ms=int(round(prev.ts_ms + ts_step * k)),
                        cls=prev.cls,
                        bbox=bbox,
                        # Interpolated frames inherit the average confidence
                        # — useful so downstream filters can still threshold.
                        conf=(prev.conf + curr.conf) / 2.0,
                        team=prev.team if prev.team == curr.team else prev.team,
                    )
                )
            densified.append(curr)
        out[track_id] = densified
    return out
