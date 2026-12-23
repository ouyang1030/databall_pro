/**
 * VfxToolDescriptor — single source of truth for everything the app
 * needs to know about a VFX effect kind.
 *
 * The descriptor bundles the four behaviours that previously had to be
 * kept in lockstep across separate switch statements scattered through
 * the codebase:
 *
 *   1. **draw**          — paint the effect each frame
 *   2. **hitTest**       — decide whether the Select tool clicked it
 *   3. **drawSelection** — paint the dashed selection outline
 *   4. **metadata**      — icon / label / category for the toolbar
 *
 * Adding a new tool now means writing one descriptor file and listing
 * it in `tools/index.ts` — no more chasing five switches for parity.
 */
import type { LucideIcon } from 'lucide-react'

import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { TextBbox } from '../drawers/drawText'
import type { DrawContext } from '../drawers/types'
import type { Vec2Norm, VfxEffect, VfxToolKind } from '../types'

/** Categories used by RightPanel preset library. Kept here so descriptor
 *  files own their category — RightPanel just groups by it. */
export type VfxToolCategory = 'basic' | 'common' | 'tactics'

/** Inputs the selection-outline renderer might want. Most tools ignore
 *  the extras; text, Timer and player plates need `textBboxes` because
 *  measurement happens during the main draw pass and can't be re-derived from
 *  the effect. */
export interface SelectionExtras {
  /** Pixel-space text rectangles populated during the latest draw frame. */
  readonly textBboxes: ReadonlyMap<string, TextBbox>
}

/** Click-forgiveness for line / segment / circle hits, in the units of the
 *  `dims` the test gets. Passed straight through to `hitTest` so each tool
 *  decides whether the tolerance applies to its geometry. */
export interface HitTestOptions {
  readonly tolerance: number
  /** Current-frame geometry for effects whose selectable pose is resolved from
   * tracking rather than stored directly on the effect. */
  readonly detections?: DrawContext['detections']
  readonly trackAnchorAt?: DrawContext['trackAnchorAt']
  /** Current calibration and source resolution, for effects whose size on
   *  screen depends on perspective (a calibrated ground ring). */
  readonly calibration?: DrawContext['calibration']
  readonly source?: DrawContext['source']
  readonly video?: DrawContext['video']
  readonly currentMs?: DrawContext['currentMs']
}

export interface VfxToolDescriptor<E extends VfxEffect> {
  /** Effect-kind discriminator this tool produces and edits.  Used as
   *  the registry key. */
  readonly kind: E['kind']

  /** `vfxStore.setTool()` value that activates this tool.  Usually
   *  equals `kind`, but stays nominally distinct because nothing in
   *  the type system guarantees they're the same shape. */
  readonly toolMode: VfxToolKind

  /** Lucide icon for the toolbar / preset tile. */
  readonly icon: LucideIcon

  /** i18n key for label / aria-label / tooltip.  Resolved at render
   *  time by callers — descriptors don't run i18n themselves so the
   *  module stays renderer-agnostic. */
  readonly i18nKey: string

  /** Right-panel preset library category.  Determines which section
   *  the auto-generated preset tile lives under. */
  readonly category: VfxToolCategory

  /** Paint the effect this frame.  Same `EffectDrawer` shape every
   *  drawer already uses — descriptors mostly just delegate. */
  draw(ctx: CanvasRenderingContext2D, effect: E, dctx: DrawContext): void

  /**
   * Is the point on this effect?  Implementations get the absolute
   * pixel coords via `dims` if they need to scale.  `point` is in
   * normalized [0,1] space.
   */
  hitTest(
    effect: E,
    point: Vec2Norm,
    dims: VideoOverlayDimensions,
    opts: HitTestOptions
  ): boolean

  /**
   * Paint the dashed selection outline + drag handles, if the
   * descriptor wants one.  Defaults to `undefined` (no overlay) when
   * a tool doesn't have a meaningful selected affordance yet — the
   * caller short-circuits silently.
   */
  drawSelection?(
    ctx: CanvasRenderingContext2D,
    effect: E,
    dctx: DrawContext,
    extras: SelectionExtras
  ): void
}

/** Type-level invariant: the descriptor registry must list every
 *  `VfxEffect['kind']` exactly once.  TS will flag missing entries
 *  on `tools/index.ts:TOOLS` if a new effect kind lands without a
 *  paired descriptor. */
export type VfxToolRegistry = {
  [K in VfxEffect['kind']]: VfxToolDescriptor<Extract<VfxEffect, { kind: K }>>
}
