import type { VfxEffect } from '../types'

/**
 * Whether an effect follows the play automatically ("dynamic"), as opposed to
 * sitting at a fixed screen pose ("static"). An effect is dynamic when it is
 * anchored to a player track (`trackId` set — see `anchorEffectToFeet`), is a
 * man-mark pair, or is a Timer with recorded source-time intervals. Everything
 * else — including keyframed arrows, which are manually animated rather than
 * tracking — reads as static.
 */
export function isDynamicEffect(effect: VfxEffect): boolean {
  if (effect.kind === 'timer') return effect.segments.length > 0
  if (effect.trackId != null || effect.kind === 'manMark') return true
  // Linked rings / formation areas are dynamic as soon as any node is pinned.
  if (effect.kind === 'linkedRings' || effect.kind === 'formationArea')
    return effect.nodes.some(n => n.trackId != null)
  return false
}

/**
 * Whether the effect is a node chain (linked rings / formation area). These
 * bind per node rather than through one anchor, so the toolbar's follow action
 * pins every node at once instead of taking the single-track path.
 */
export function isChainEffect(
  effect: VfxEffect
): effect is Extract<VfxEffect, { kind: 'linkedRings' | 'formationArea' }> {
  return effect.kind === 'linkedRings' || effect.kind === 'formationArea'
}

/**
 * Whether the "track" action applies to this effect — i.e. it can be anchored
 * to a player so it follows them. The three arrow shapes (`arrow`, `arrow3d`
 * carpet, `arc3d` lob) are treated as static telestration marks and never offer
 * tracking; `manMark` is already permanently player-bound, and Timer uses the
 * toolbar action for recording rather than player binding. The remaining kinds
 * carry a single free anchor that `anchorEffectToFeet` can pin to a player.
 */
export function isTrackableEffect(effect: VfxEffect): boolean {
  switch (effect.kind) {
    // Text/zone/magnifier/carpet all carry a free anchor; the
    // spotlight (and its Halo look) can sit statically or follow a player — all
    // offer the static↔track toggle like the magnifier.
    case 'text':
    case 'zone':
    case 'magnifier':
    case 'carpetRect':
    case 'spotlight':
      return true
    // Arrows / terrain lines are static marks; manMark binds two tracks and
    // linkedRings / formationArea bind their nodes individually (click each
    // player) — none offer the single static↔track toggle.
    case 'arrow':
    case 'arrow3d':
    case 'arc3d':
    case 'freeForm':
    case 'manMark':
    case 'linkedRings':
    case 'formationArea':
    case 'terrainLine':
    case 'visionCone':
    case 'timer':
    case 'movePlayer':
      return false
  }
}
