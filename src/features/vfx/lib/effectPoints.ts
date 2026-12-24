import type { Vec2Norm, VfxEffect } from '../types'

/**
 * A copy of the effect with `move` applied to every stored position, keyframes
 * and control points included. Positions an older version saved in pitch metres
 * no longer agree with the moved ones and are dropped.
 *
 * `following` tells `move` that a player stands in for this position: it is only
 * where the point was when it was bound.
 */
export function movePoints(
  effect: VfxEffect,
  move: (point: Vec2Norm, following?: boolean) => Vec2Norm
): VfxEffect {
  switch (effect.kind) {
    case 'arrow':
      return {
        ...effect,
        start: move(effect.start),
        end: move(effect.end),
        mid: effect.mid && move(effect.mid),
        keyframes: effect.keyframes?.map(kf => ({
          ...kf,
          start: move(kf.start),
          end: move(kf.end),
        })),
      }
    case 'arrow3d':
    case 'arc3d':
      return { ...effect, start: move(effect.start), end: move(effect.end) }
    case 'text':
    case 'timer':
      return { ...effect, pos: move(effect.pos) }
    case 'movePlayer':
      return {
        ...effect,
        source: move(effect.source),
        target: move(effect.target),
      }
    case 'magnifier':
    case 'spotlight':
      return { ...effect, center: move(effect.center) }
    case 'terrainLine':
      return {
        ...effect,
        a: move(effect.a),
        b: move(effect.b),
        aField: undefined,
        bField: undefined,
      }
    case 'zone':
      return {
        ...effect,
        points: effect.points.map((point, i) =>
          move(point, effect.pointTrackIds?.[i] != null)
        ),
        pointsField: undefined,
      }
    case 'freeForm':
      return { ...effect, points: effect.points.map(point => move(point)) }
    case 'visionCone':
      return {
        ...effect,
        apex: move(effect.apex),
        left: move(effect.left),
        right: move(effect.right),
      }
    case 'linkedRings':
    case 'formationArea':
      return {
        ...effect,
        nodes: effect.nodes.map(node => ({
          ...node,
          center: move(node.center, node.trackId !== undefined),
        })),
      }
    case 'manMark': {
      const following = effect.tracking !== false
      const { defenderCenter, attackerCenter } = effect
      return {
        ...effect,
        defenderCenter: defenderCenter && move(defenderCenter, following),
        attackerCenter: attackerCenter && move(attackerCenter, following),
      }
    }
    case 'playerPlate':
      return effect
  }
}

/** Every stored position of the effect. */
export function effectPoints(effect: VfxEffect): Vec2Norm[] {
  const points: Vec2Norm[] = []
  movePoints(effect, point => {
    points.push(point)
    return point
  })
  return points
}
