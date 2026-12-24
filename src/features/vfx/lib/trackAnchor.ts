import type { Detection, VfxEffect, Vec2Norm } from '../types'
import { movePoints } from './effectPoints'
import { detectionFeet } from './fieldPosition'

/**
 * Topmost player / goalkeeper detection whose bbox contains the normalized
 * `point`, or null. Later detections win, matching draw order (a player drawn
 * on top is the one you click). Used by the `select` tool to bind an effect to a
 * player.
 */
export function hitTestPlayerAt(
  detections: readonly Detection[],
  point: Vec2Norm
): Detection | null {
  let hit: Detection | null = null
  for (const d of detections) {
    if (d.trackId === undefined) continue
    if (d.cls !== 'player' && d.cls !== 'goalkeeper') continue
    const [x, y, w, h] = d.bbox
    if (
      point[0] >= x &&
      point[0] <= x + w &&
      point[1] >= y &&
      point[1] <= y + h
    ) {
      hit = d
    }
  }
  return hit
}

/** Topmost visible player/goalkeeper under `point`, even without a track id.
 * Static snapshot tools can use the detection geometry without binding it. */
export function hitTestVisiblePlayerAt(
  detections: readonly Detection[],
  point: Vec2Norm
): Detection | null {
  let hit: Detection | null = null
  for (const detection of detections) {
    if (detection.cls !== 'player' && detection.cls !== 'goalkeeper') continue
    const [x, y, w, h] = detection.bbox
    if (
      point[0] >= x &&
      point[0] <= x + w &&
      point[1] >= y &&
      point[1] <= y + h
    ) {
      hit = detection
    }
  }
  return hit
}

/** Static player-ring placement stays unbound but lands cleanly at the visible
 * player's ground contact whenever the click falls inside their bbox. */
export function snapPointToVisiblePlayerFeet(
  detections: readonly Detection[],
  point: Vec2Norm
): Vec2Norm {
  const player = hitTestVisiblePlayerAt(detections, point)
  return player ? detectionFeet(player) : point
}

/** The effect's primary anchor point — the one pinned to the player's feet when
 * the effect follows a single track. Multi-anchor shapes return null. */
export function primaryAnchor(e: VfxEffect): Vec2Norm | null {
  switch (e.kind) {
    case 'arrow':
    case 'arrow3d':
    case 'arc3d':
      return e.start
    case 'text':
      return e.pos
    case 'terrainLine':
      return e.a
    case 'magnifier':
    case 'spotlight':
      return e.center
    case 'zone':
    case 'freeForm':
    case 'timer':
    case 'movePlayer':
    case 'visionCone':
    case 'manMark':
    case 'linkedRings':
    case 'formationArea':
    case 'playerPlate':
      // Static multi-point shapes / multi-track binders — no single follow
      // anchor to translate to a player's feet.
      return null
  }
}

/**
 * Return a copy of `effect` translated so its primary anchor sits at `feet`
 * (a player's ground-contact point), preserving shape and size — this is how a
 * bound effect "follows" a player each frame without mutating the stored pose.
 * A keyframed arrow drops its keyframes in the copy so the track drives position
 * instead of the animation. Null when the effect has no single anchor.
 */
export function anchorEffectToFeet(
  effect: VfxEffect,
  feet: Vec2Norm
): VfxEffect | null {
  const anchor = primaryAnchor(effect)
  if (!anchor) return null
  const dx = feet[0] - anchor[0]
  const dy = feet[1] - anchor[1]
  const moved = movePoints(effect, ([x, y]) => [x + dx, y + dy])
  return moved.kind === 'arrow' ? { ...moved, keyframes: undefined } : moved
}

/** Feet (ground-contact) of a bound player in a frame, or null if the track is
 *  absent this frame (caller hides the effect). */
export function feetOfTrack(
  detections: readonly Detection[],
  trackId: number
): Vec2Norm | null {
  const det = detections.find(d => d.trackId === trackId)
  return det ? detectionFeet(det) : null
}
