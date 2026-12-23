import type { VfxEffect } from '../types'

/**
 * Effect kinds that lie ON the pitch and should be occluded by players / the
 * ball (drawn before the occlusion punch). The rest — text, magnifier,
 * man-mark halos, and the lob arc (which flies above the players) — are
 * floating annotations drawn on top, after the punch.
 */
export const GROUND_EFFECT_KINDS: ReadonlySet<VfxEffect['kind']> = new Set([
  'arrow',
  'freeForm',
  'zone',
  'spotlight',
  'linkedRings',
  'formationArea',
  'visionCone',
  'terrainLine',
  'playerPlate',
])

/**
 * Effects in the order they are painted: ground effects first, then floating
 * annotations, each group in list order. The last one is on top.
 *
 * The one ordering both the paint loop and the hit-test use. Hit-testing used
 * to walk the plain list backwards, so a Zone created after a Text sat under
 * it on screen but won the click, and the Text could not be selected.
 */
export function effectsInPaintOrder<E extends VfxEffect>(
  effects: readonly E[]
): E[] {
  return [
    ...effects.filter(effect => GROUND_EFFECT_KINDS.has(effect.kind)),
    ...effects.filter(effect => !GROUND_EFFECT_KINDS.has(effect.kind)),
  ]
}
