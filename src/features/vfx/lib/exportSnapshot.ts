import type { Detection, HoldSegment, VfxEffect } from '../types'
import { GROUND_EFFECT_KINDS } from './effectLayer'

export interface VfxExportModelSnapshot {
  effects: readonly VfxEffect[]
  holds: readonly HoldSegment[]
}

/**
 * Detach export input from the live editor store. Export can take minutes, so
 * later property edits must not alter frames that have not been rendered yet.
 */
export function createVfxExportModelSnapshot(
  effects: readonly VfxEffect[],
  holds: readonly HoldSegment[]
): VfxExportModelSnapshot {
  return structuredClone({ effects, holds })
}

/**
 * What an exported frame needs the video's picture for, if at all. Fetching it
 * is a seek per frame.
 *
 * - `copied`: a magnifier shows it, so it has to be the right one.
 * - `outlined`: people are cut out of what is drawn on the pitch. That works
 *   without the picture as well, only less exactly.
 */
export function pictureUse(
  visibleEffects: readonly VfxEffect[],
  detections: readonly Detection[]
): 'copied' | 'outlined' | null {
  if (visibleEffects.some(effect => effect.kind === 'magnifier')) {
    return 'copied'
  }
  return detections.length > 0 &&
    visibleEffects.some(effect => GROUND_EFFECT_KINDS.has(effect.kind))
    ? 'outlined'
    : null
}
