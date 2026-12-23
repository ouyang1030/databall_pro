/**
 * Entrance animation: scheduling the reveals the drawers already own.
 *
 * Every drawer ships its own "generation" animation — strokes clip their path
 * parameter, Zone and Formation Area expand from their visual centre, Vision
 * Cone fans out from its apex, tracked rings rise over 900 ms. What none of
 * them had was a *schedule*: the reveal started the instant the effect became
 * visible, so every drawing on one frozen frame started together and a
 * step-by-step explanation ("arrow, then zone, then text") could not be
 * authored. That is what {@link EnterSpec.delayMs} adds.
 *
 * This module is the whole policy, as pure functions:
 *
 * - which channel an effect kind animates on (geometry vs. opacity),
 * - how long its built-in reveal runs,
 * - what a freshly committed drawing gets by default,
 * - how a schedule is squeezed to fit inside its freeze hold,
 * - and the linear progress the draw loop feeds back into the drawers.
 *
 * Nothing here reads a clock. The caller supplies elapsed time — presentation
 * ms while a hold plays and during burn-in export, wall time while the editor
 * is paused on a frame — so preview and export share one function rather than
 * one convention.
 */

import type { EnterSpec, VfxEffect } from '../types'
import {
  MAX_REVEAL_DURATION_MS,
  REVEAL_DURATION_MS,
  revealProgress,
} from '../drawers/reveal'

/** Upper bounds the schema accepts, so a corrupt row cannot stall a drawing. */
export const MAX_ENTER_DURATION_MS = 10_000
export const MAX_ENTER_DELAY_MS = 60_000

/** Gap between consecutive drawings committed onto the same freeze hold. */
export const ENTER_STAGGER_MS = 300

/** Shortest window an entrance may be clamped into at the end of a hold. */
export const MIN_ENTER_WINDOW_MS = 120

/**
 * Which channel an effect kind animates on.
 *
 * `geometry` kinds respond to `DrawContext.reveal` / `revealElapsedMs`.
 * `fade` kinds (text, magnifier) have no geometry reveal at all, so `auto`
 * degrades to an opacity ramp rather than doing nothing.
 */
export type EnterChannel = 'geometry' | 'fade'

const FADE_ONLY_KINDS = new Set<VfxEffect['kind']>(['text', 'magnifier'])

/** Kinds whose built-in entrance is the 900 ms player-ring rise. */
const RING_KINDS = new Set<VfxEffect['kind']>([
  'spotlight',
  'linkedRings',
  'manMark',
  'formationArea',
  'playerPlate',
])

export function enterChannelFor(kind: VfxEffect['kind']): EnterChannel {
  return FADE_ONLY_KINDS.has(kind) ? 'fade' : 'geometry'
}

/** The duration this kind's built-in reveal runs for when unconfigured. */
export function nativeEnterDurationMs(kind: VfxEffect['kind']): number {
  return RING_KINDS.has(kind) ? MAX_REVEAL_DURATION_MS : REVEAL_DURATION_MS
}

/** The entrance a freshly committed drawing receives, at its stagger slot. */
export function defaultEnterFor(
  kind: VfxEffect['kind'],
  delayMs: number
): EnterSpec {
  return {
    kind: 'auto',
    durationMs: nativeEnterDurationMs(kind),
    delayMs: Math.max(0, Math.min(delayMs, MAX_ENTER_DELAY_MS)),
  }
}

/** The delay slot the next drawing committed onto `holdId` should take. */
export function nextStaggerDelayMs(
  effects: readonly VfxEffect[],
  holdId: string
): number {
  const attached = effects.filter(effect => effect.holdId === holdId).length
  return Math.min(attached * ENTER_STAGGER_MS, MAX_ENTER_DELAY_MS)
}

/** Does this schedule run past the end of a hold of `holdDurationMs`? */
export function enterExceedsHold(
  spec: EnterSpec,
  holdDurationMs: number
): boolean {
  if (!Number.isFinite(holdDurationMs) || holdDurationMs <= 0) return false
  return spec.delayMs + spec.durationMs > holdDurationMs
}

/**
 * Squeeze a schedule so its entrance finishes before the hold does.
 *
 * The spec is explicit that an over-long entrance is *clamped, not skipped*:
 * the analyst still sees the whole animation, just faster. The delay yields
 * first (it carries no visual information), down to a floor that keeps at
 * least {@link MIN_ENTER_WINDOW_MS} of animation on screen.
 */
export function clampEnterToHold(
  spec: EnterSpec,
  holdDurationMs: number | undefined
): EnterSpec {
  if (
    holdDurationMs === undefined ||
    !Number.isFinite(holdDurationMs) ||
    holdDurationMs <= 0 ||
    !enterExceedsHold(spec, holdDurationMs)
  ) {
    return spec
  }
  const window = Math.min(spec.durationMs, holdDurationMs)
  const delayMs = Math.max(
    0,
    Math.min(
      spec.delayMs,
      holdDurationMs - Math.min(window, MIN_ENTER_WINDOW_MS)
    )
  )
  return {
    ...spec,
    delayMs,
    durationMs: Math.max(
      1,
      Math.min(spec.durationMs, holdDurationMs - delayMs)
    ),
  }
}

/** Presentation ms after which this schedule has finished animating. */
export function enterWindowMs(spec: EnterSpec): number {
  return spec.delayMs + spec.durationMs
}

/** Linear schedule progress in [0,1]; 1 before the animation has anything to do. */
export function enterLinearProgress(
  spec: EnterSpec,
  elapsedMs: number
): number {
  if (spec.kind === 'none') return 1
  if (!Number.isFinite(elapsedMs)) return 1
  if (!Number.isFinite(spec.durationMs) || spec.durationMs <= 0) return 1
  const t = (elapsedMs - spec.delayMs) / spec.durationMs
  return Math.min(Math.max(t, 0), 1)
}

/**
 * What the draw loop hands the drawers for one frame.
 *
 * `geometryProgress` is fed back as a *synthetic* elapsed time scaled onto each
 * family's built-in constant, so a configured duration reaches both the 450 ms
 * shape reveals and the 900 ms ring entrances without any drawer knowing this
 * module exists.
 */
export interface EnterRenderState {
  /** Linear [0,1] progress of the geometry reveal. */
  geometryProgress: number
  /** Opacity multiplier in [0,1]. */
  alpha: number
  /** `DrawContext.reveal` for this frame. */
  reveal: number
  /** `DrawContext.revealElapsedMs` for this frame. */
  revealElapsedMs: number
}

/** Fully-formed, fully-opaque — what an entrance settles to. */
export const ENTER_SETTLED: EnterRenderState = {
  geometryProgress: 1,
  alpha: 1,
  reveal: 1,
  revealElapsedMs: MAX_REVEAL_DURATION_MS,
}

function settledWithAlpha(alpha: number): EnterRenderState {
  return { ...ENTER_SETTLED, alpha }
}

/** Resolve one frame of an entrance. `channel` comes from {@link enterChannelFor}. */
export function enterRenderState(
  spec: EnterSpec,
  channel: EnterChannel,
  elapsedMs: number
): EnterRenderState {
  const t = enterLinearProgress(spec, elapsedMs)
  if (spec.kind === 'none') return ENTER_SETTLED
  if (spec.kind === 'fade' || channel === 'fade') {
    return settledWithAlpha(revealProgress(t * REVEAL_DURATION_MS))
  }
  return {
    geometryProgress: t,
    // Some geometry drawers intentionally reveal only part of their visual
    // (for example Zone grows its fill while retaining the complete border).
    // Hide the whole effect during its authored delay so those completed
    // details cannot appear before this effect's stagger slot begins.
    alpha: elapsedMs <= spec.delayMs ? 0 : 1,
    reveal: revealProgress(t * REVEAL_DURATION_MS),
    revealElapsedMs: t * MAX_REVEAL_DURATION_MS,
  }
}
