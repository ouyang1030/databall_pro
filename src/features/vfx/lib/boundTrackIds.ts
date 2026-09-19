import type { VfxEffect } from '../types'

/**
 * Every AI track id an effect currently follows.
 *
 * Not only the base `trackId`: a Linked Rings or Formation Area node, a Zone
 * vertex and a live Man Marking pair each hold their own. A static Man
 * Marking snapshot (`tracking === false`) draws from its saved feet, so its
 * ids no longer matter.
 */
export function boundTrackIds(effect: VfxEffect): number[] {
  const ids: number[] = []
  if (effect.trackId !== undefined) ids.push(effect.trackId)
  switch (effect.kind) {
    case 'linkedRings':
    case 'formationArea':
      for (const node of effect.nodes) {
        if (node.trackId !== undefined) ids.push(node.trackId)
      }
      break
    case 'zone':
      for (const id of effect.pointTrackIds ?? []) {
        if (id != null) ids.push(id)
      }
      break
    case 'manMark':
      if (effect.tracking !== false) {
        ids.push(effect.defenderTrackId, effect.attackerTrackId)
      }
      break
    default:
      break
  }
  return ids
}
