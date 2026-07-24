import type { VfxEffect, Vec2Norm } from '../types'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'

/**
 * Translate every normalized point of an effect by (dx, dy) — the primitive
 * behind dragging a selected effect around by its dashed box. Field-locked
 * coordinates (zone pitch metres) are dropped so the moved shape rides
 * screen space, matching how anchoring to a player detaches the grass-lock.
 * `manMark` binds two track ids (no free geometry) and is returned unchanged.
 */
export function translateEffect(
  effect: VfxEffect,
  dx: number,
  dy: number
): VfxEffect {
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
      return effect
  }
}

/** Whether an effect can be dragged as a whole (man-mark binds tracks; a
 *  track-anchored effect follows a player, so its stored geometry can't be
 *  freely moved). Linked rings can be dragged only while every node is static. */
export function isMovableEffect(effect: VfxEffect): boolean {
  if (effect.kind === 'manMark') return false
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
 * text/timer bbox hasn't been measured yet.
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
