import type { VfxToolKind } from '../types'

/** Multi-player / multi-point tools share the same top-of-video completion
 * affordance once their first selection has been made. */
export function shouldShowFinishAuthoringHint(
  tool: VfxToolKind,
  zonePointCount: number,
  chainNodeCount: number,
  manMarkDefenderPending: boolean
): boolean {
  if (tool === 'zone') return zonePointCount > 0
  if (tool === 'linkedRings' || tool === 'formationArea') {
    return chainNodeCount > 0
  }
  return tool === 'manMark' && manMarkDefenderPending
}
