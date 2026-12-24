import type { VfxEffect } from '../types'

/**
 * Whether an effect follows the play automatically ("dynamic"), as opposed to
 * sitting at a fixed screen pose ("static"). An effect is dynamic when it is
 * anchored to a player track (`trackId` or Zone `pointTrackIds`), is a man-mark
 * pair or a player plate, or is a Timer with recorded source-time intervals.
 * Everything else — including keyframed arrows, which are manually animated
 * rather than tracking — reads as static.
 */
export function isDynamicEffect(effect: VfxEffect): boolean {
  if (effect.kind === 'timer') return effect.segments.length > 0
  if (effect.kind === 'manMark') return effect.tracking !== false
  if (effect.kind === 'playerPlate') return true
  if (effect.kind === 'zone')
    return effect.pointTrackIds?.some(id => id != null) ?? false
  if (effect.trackId != null) return true
  // Linked rings / formation areas are dynamic as soon as any node is pinned.
  if (effect.kind === 'linkedRings' || effect.kind === 'formationArea')
    return effect.nodes.some(n => n.trackId != null)
  return false
}

/**
 * Whether the effect can belong to a freeze: it stands still like the picture.
 * One that follows a player is on the real timeline, and so is a Timer, running
 * or not: it counts source time, which a freeze stops.
 */
export function canFreeze(effect: VfxEffect): boolean {
  return effect.kind !== 'timer' && !isDynamicEffect(effect)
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
 * tracking; Man Marking uses the same action for its two saved track ids, and
 * Timer uses it for recording rather than player binding. Zone uses per-vertex
 * binding; the remaining supported kinds carry one free anchor.
 */
export function isTrackableEffect(effect: VfxEffect): boolean {
  switch (effect.kind) {
    // Zone owns a per-vertex follow path; the other cases carry one free
    // anchor. All offer the same static↔track toolbar action.
    case 'text':
    case 'zone':
    case 'magnifier':
    case 'spotlight':
      return true
    // Arrows / terrain lines are static marks; Man Marking and node chains use
    // their own multi-anchor follow handlers rather than the single-track path;
    // a player plate always follows its player.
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
    case 'playerPlate':
      return false
  }
}
