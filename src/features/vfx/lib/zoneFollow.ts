import { detectionFeet } from './fieldPosition'
import { feetOfTrack, hitTestPlayerAt } from './trackAnchor'
import type { Detection, Vec2Norm, ZoneEffect } from '../types'

export interface ZoneFollowVertices {
  points: Vec2Norm[]
  pointTrackIds: (number | null)[]
}

/**
 * Toggle a Zone between static geometry and per-vertex player following.
 *
 * Enabling follow independently hit-tests every displayed vertex. A hit is
 * snapped to the detection bbox bottom-centre (the pitch-plane foot point);
 * empty-grass vertices stay static. Disabling follow snapshots the exact-time
 * resolved feet so the polygon freezes where it is currently visible.
 */
export function zoneFollowVertices(
  effect: ZoneEffect,
  detections: readonly Detection[] | undefined,
  follow: boolean,
  trackAnchorAt?: (
    trackId: number
  ) => { feet: Vec2Norm; opacity: number } | null,
  displayedPoints: readonly Vec2Norm[] = effect.points
): ZoneFollowVertices {
  const base =
    displayedPoints.length === effect.points.length
      ? displayedPoints
      : effect.points

  if (follow) {
    const players = base.map(point =>
      detections ? hitTestPlayerAt(detections, point) : null
    )
    return {
      points: base.map((point, index) => {
        const player = players[index]
        return player ? detectionFeet(player) : point
      }),
      pointTrackIds: players.map(player => player?.trackId ?? null),
    }
  }

  if (
    effect.pointTrackIds &&
    effect.pointTrackIds.length === effect.points.length
  ) {
    return {
      points: effect.points.map((point, index) => {
        const trackId = effect.pointTrackIds?.[index]
        if (trackId == null) return point
        return (
          trackAnchorAt?.(trackId)?.feet ??
          feetOfTrack(detections ?? [], trackId) ??
          point
        )
      }),
      pointTrackIds: effect.points.map(() => null),
    }
  }

  return {
    points: [...effect.points],
    pointTrackIds: effect.points.map(() => null),
  }
}
