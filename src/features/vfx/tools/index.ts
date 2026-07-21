/**
 * Central registry of all user-effect tools.
 *
 * The `VfxToolRegistry` type guarantees one descriptor per
 * `VfxEffect['kind']` — TypeScript will fail to compile this file if a
 * new effect kind is added to `../types.ts` without a paired
 * descriptor here.  That's the whole point of the descriptor pattern:
 * we trade a five-place switch update for one missing-key error.
 */
import { arrowTool } from './arrowTool'
import { arrow3dTool } from './arrow3dTool'
import { arc3dTool } from './arc3dTool'
import { carpetRectTool } from './carpetRectTool'
import { manMarkTool } from './manMarkTool'
import { distanceLineTool } from './distanceLineTool'
import { lineTool } from './lineTool'
import { formationAreaTool } from './formationAreaTool'
import { freeFormTool } from './freeFormTool'
import { linkedRingsTool } from './linkedRingsTool'
import { magnifierTool } from './magnifierTool'
import { movePlayerTool } from './movePlayerTool'
import { terrainLineTool } from './terrainLineTool'
import { visionConeTool } from './visionConeTool'
import { spotlightTool } from './spotlightTool'
import { textTool } from './textTool'
import { timerTool } from './timerTool'
import { zoneTool } from './zoneTool'
import type { VfxToolDescriptor, VfxToolRegistry } from './types'
import type { VfxEffect } from '../types'

export const TOOLS: VfxToolRegistry = {
  arrow: arrowTool,
  arrow3d: arrow3dTool,
  arc3d: arc3dTool,
  carpetRect: carpetRectTool,
  manMark: manMarkTool,
  distanceLine: distanceLineTool,
  line: lineTool,
  linkedRings: linkedRingsTool,
  formationArea: formationAreaTool,
  freeForm: freeFormTool,
  terrainLine: terrainLineTool,
  visionCone: visionConeTool,
  magnifier: magnifierTool,
  movePlayer: movePlayerTool,
  spotlight: spotlightTool,
  text: textTool,
  timer: timerTool,
  zone: zoneTool,
}

/**
 * Typed lookup that preserves the effect-kind narrowing.  Use this in
 * places where you're iterating over the union and need TS to know
 * the returned descriptor matches the current effect's kind — passing
 * a `VfxEffect` to `TOOLS[effect.kind]` would otherwise widen the
 * descriptor's effect generic to the union root.
 */
export function toolFor<E extends VfxEffect>(effect: E): VfxToolDescriptor<E> {
  // The cast is sound because the registry is typed
  // `Record<E['kind'], VfxToolDescriptor<Extract<VfxEffect, {kind:K}>>>` —
  // TS just can't follow the conditional indexing through the union.
  return TOOLS[effect.kind] as unknown as VfxToolDescriptor<E>
}

export type { VfxToolDescriptor, VfxToolRegistry } from './types'
