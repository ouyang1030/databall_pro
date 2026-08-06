import type { HoldSegment, VfxEffect } from '../types'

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

/** Magnifier pixels must come from the export frame, not the editor's video. */
export function hasMagnifierEffect(snapshot: VfxExportModelSnapshot): boolean {
  return snapshot.effects.some(effect => effect.kind === 'magnifier')
}
