import type { VfxEffect, VfxToolKind } from '../types'

/** Effects whose completed paused rendering still changes with wall time. */
export function hasContinuousPausedEffectAnimation(
  effects: readonly VfxEffect[],
  visibleEffectIds?: ReadonlySet<string>
): boolean {
  return effects.some(
    effect =>
      (visibleEffectIds?.has(effect.id) ?? true) &&
      (((effect.kind === 'arrow' || effect.kind === 'arc3d') &&
        effect.shine != null) ||
        effect.kind === 'zone' ||
        effect.kind === 'manMark' ||
        effect.kind === 'movePlayer' ||
        effect.kind === 'visionCone' ||
        ('showDistance' in effect && effect.showDistance === true))
  )
}

/** A chain draft only animates when its distance-label shine is enabled. */
export function hasContinuousPausedDraftAnimation(input: {
  hasDraft: boolean
  selectedTool: VfxToolKind
  linkedRingsShowDistance: boolean
  formationAreaShowDistance: boolean
}): boolean {
  if (!input.hasDraft) return false
  if (input.selectedTool === 'linkedRings') {
    return input.linkedRingsShowDistance
  }
  if (input.selectedTool === 'formationArea') {
    return input.formationAreaShowDistance
  }
  return false
}
