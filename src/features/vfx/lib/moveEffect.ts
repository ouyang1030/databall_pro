import type { VfxEffect, Vec2Norm } from '../types'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'

/**
 * Every stored position of an effect that a translation moves — the points
 * `translateEffect` shifts, keyframes and control points included.
 */
function translatedPoints(effect: VfxEffect): readonly Vec2Norm[] {
  switch (effect.kind) {
    case 'arrow':
      return [
        effect.start,
        effect.end,
        ...(effect.mid ? [effect.mid] : []),
        ...(effect.keyframes ?? []).flatMap(kf => [kf.start, kf.end]),
      ]
    case 'arrow3d':
    case 'arc3d':
      return [effect.start, effect.end]
    case 'text':
    case 'timer':
      return [effect.pos]
    case 'movePlayer':
      return [effect.source, effect.target]
    case 'magnifier':
    case 'spotlight':
      return [effect.center]
    case 'terrainLine':
      return [effect.a, effect.b]
    case 'zone':
    case 'freeForm':
      return effect.points
    case 'visionCone':
      return [effect.apex, effect.left, effect.right]
    case 'linkedRings':
    case 'formationArea':
      return effect.nodes.map(n => n.center)
    case 'manMark':
    case 'playerPlate':
      return []
  }
}

/**
 * Limit a drag so no point of the effect leaves the frame.
 *
 * `translateEffect` used to apply the pointer delta as-is. Grabbing a zone by
 * its middle and pushing it against the frame edge put its far vertices past
 * the edge, the schema rejected the saved row on the next load, and the
 * effect vanished. Each axis is clamped to the room the extreme points have
 * left; a point already outside the frame (saved before this clamp) may move
 * back in but not further out.
 */
export function clampTranslation(
  effect: VfxEffect,
  dx: number,
  dy: number
): [number, number] {
  const points = translatedPoints(effect)
  if (points.length === 0) return [dx, dy]
  const clampAxis = (delta: number, axis: 0 | 1) => {
    const values = points.map(p => p[axis])
    const lowest = Math.min(...values)
    const highest = Math.max(...values)
    const minDelta = Math.min(-lowest, 0)
    const maxDelta = Math.max(1 - highest, 0)
    return Math.min(Math.max(delta, minDelta), maxDelta)
  }
  return [clampAxis(dx, 0), clampAxis(dy, 1)]
}

/**
 * Translate every normalized point of an effect by (dx, dy) — the primitive
 * behind dragging a selected effect around by its dashed box. The delta is
 * clamped so the effect stays inside the frame (see `clampTranslation`).
 * Field-locked coordinates (zone pitch metres) are dropped so the moved shape
 * rides screen space, matching how anchoring to a player detaches the
 * grass-lock. `manMark` and `playerPlate` belong to players (no free geometry)
 * and are returned unchanged.
 */
export function translateEffect(
  effect: VfxEffect,
  requestedDx: number,
  requestedDy: number
): VfxEffect {
  const [dx, dy] = clampTranslation(effect, requestedDx, requestedDy)
  if (dx === 0 && dy === 0) return effect
  const shift = (p: Vec2Norm): Vec2Norm => [p[0] + dx, p[1] + dy]
  switch (effect.kind) {
    case 'arrow':
      return {
        ...effect,
        start: shift(effect.start),
        end: shift(effect.end),
        mid: effect.mid ? shift(effect.mid) : undefined,
        keyframes: effect.keyframes?.map(kf => ({
          ...kf,
          start: shift(kf.start),
          end: shift(kf.end),
        })),
      }
    case 'arrow3d':
      return {
        ...effect,
        start: shift(effect.start),
        end: shift(effect.end),
        ...('aField' in effect ? { aField: undefined, bField: undefined } : {}),
      }
    case 'arc3d':
      return { ...effect, start: shift(effect.start), end: shift(effect.end) }
    case 'text':
    case 'timer':
      return { ...effect, pos: shift(effect.pos) }
    case 'movePlayer':
      return {
        ...effect,
        source: shift(effect.source),
        target: shift(effect.target),
      }
    case 'magnifier':
    case 'spotlight':
      return { ...effect, center: shift(effect.center) }
    case 'terrainLine':
      return {
        ...effect,
        a: shift(effect.a),
        b: shift(effect.b),
        aField: undefined,
        bField: undefined,
      }
    case 'zone':
      return {
        ...effect,
        points: effect.points.map(shift),
        pointsField: undefined,
        pointTrackIds: undefined,
        trackId: undefined,
      }
    case 'freeForm':
      return { ...effect, points: effect.points.map(shift) }
    case 'visionCone':
      return {
        ...effect,
        apex: shift(effect.apex),
        left: shift(effect.left),
        right: shift(effect.right),
      }
    case 'linkedRings':
    case 'formationArea':
      return {
        ...effect,
        nodes: effect.nodes.map(n => ({ ...n, center: shift(n.center) })),
      }
    case 'manMark':
    case 'playerPlate':
      return effect
  }
}

/** Whether an effect can be dragged as a whole (man-mark and player plates
 *  belong to players; a track-anchored effect follows one, so its stored
 *  geometry can't be freely moved). Linked rings can be dragged only while every
 *  node is static. */
export function isMovableEffect(effect: VfxEffect): boolean {
  if (effect.kind === 'manMark' || effect.kind === 'playerPlate') return false
  if (effect.kind === 'linkedRings' || effect.kind === 'formationArea')
    return effect.nodes.every(n => n.trackId === undefined)
  if (effect.kind === 'zone' && effect.pointTrackIds?.some(id => id != null)) {
    return false
  }
  return effect.trackId === undefined
}

/**
 * Axis-aligned screen bounds (pixels) enclosing an effect, for hit-testing a
 * "grab anywhere inside the box to move" gesture. `apexPx` optionally extends
 * the box to a lob's arc peak. A static Man Marking snapshot uses its two saved
 * feet; a legacy/live-only pair has no stored bounds. Returns null when a
 * text/timer/plate bbox hasn't been measured yet.
 */
export function effectBoundsPx(
  effect: VfxEffect,
  dims: VideoOverlayDimensions,
  textBbox?: { x: number; y: number; w: number; h: number },
  apexPx?: [number, number] | null
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  const pts: Vec2Norm[] = []
  switch (effect.kind) {
    case 'arrow':
    case 'arrow3d':
    case 'arc3d':
      pts.push(effect.start, effect.end)
      if (effect.kind === 'arrow' && effect.mid) pts.push(effect.mid)
      break
    case 'terrainLine':
      pts.push(effect.a, effect.b)
      break
    case 'zone':
      pts.push(...effect.points)
      break
    case 'freeForm':
      pts.push(...effect.points)
      break
    case 'movePlayer': {
      pts.push(effect.source, effect.target)
      const [w, h] = effect.cutoutSize
      const [ax, ay] = effect.cutoutAnchor
      pts.push(
        [effect.target[0] - ax * w, effect.target[1] - ay * h],
        [effect.target[0] + (1 - ax) * w, effect.target[1] + (1 - ay) * h]
      )
      break
    }
    case 'visionCone':
      pts.push(effect.apex, effect.left, effect.right)
      break
    case 'magnifier': {
      const [cx, cy] = effect.center
      pts.push([cx - effect.radius, cy - effect.radius])
      pts.push([cx + effect.radius, cy + effect.radius])
      break
    }
    case 'spotlight': {
      // A small box around the ring centre lets an unbound spotlight be
      // selected/moved; a bound one is player-anchored (not movable).
      const [cx, cy] = effect.center
      pts.push([cx - 0.03, cy - 0.03])
      pts.push([cx + 0.03, cy + 0.03])
      break
    }
    case 'linkedRings':
    case 'formationArea':
      // Box spans the stored node centres. Positions bound nodes at their
      // stored anchor (not the live feet) — acceptable, matching the other
      // track-bound effects whose toolbar sits at the un-followed pose.
      pts.push(...effect.nodes.map(n => n.center))
      break
    case 'text':
    case 'timer':
    case 'playerPlate':
      if (!textBbox) return null
      return {
        minX: textBbox.x,
        minY: textBbox.y,
        maxX: textBbox.x + textBbox.w,
        maxY: textBbox.y + textBbox.h,
      }
    case 'manMark':
      if (!effect.defenderCenter || !effect.attackerCenter) return null
      pts.push(effect.defenderCenter, effect.attackerCenter)
      break
  }
  if (pts.length === 0) return null
  const xs = pts.map(p => p[0] * dims.width)
  const ys = pts.map(p => p[1] * dims.height)
  if (apexPx) {
    xs.push(apexPx[0])
    ys.push(apexPx[1])
  }
  return {
    minX: Math.min(...xs),
    minY: Math.min(...ys),
    maxX: Math.max(...xs),
    maxY: Math.max(...ys),
  }
}
