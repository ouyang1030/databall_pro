/**
 * Runtime shape validation for `VfxEffect`.
 *
 * Why this exists: the persistence layer (`useVfxPersistence`) reads
 * effect payloads back from SQLite as plain JSON strings.  Until now
 * the deserialized blobs were `as VfxEffect`-cast straight into the
 * store — which silently lets malformed rows pollute the canvas with
 * NaN coordinates the first time the drawer touches them.
 *
 * The validators here are hand-rolled (no zod dep) so the schema
 * lives next to the type definitions it mirrors.  Add a new effect
 * kind in `../types.ts` ⇒ extend this module ⇒ tests catch the gap.
 *
 * `parseEffect` returns `null` for invalid input rather than throwing
 * — the caller (one row at a time) logs the failure and skips.
 */

import type {
  Arrow3dEffect,
  ArrowEffect,
  ArrowKeyframe,
  ArrowStyle,
  DistanceLineEffect,
  LineEffect,
  MagnifierEffect,
  TextEffect,
  Vec2Norm,
  VfxEffect,
  ZoneEffect,
} from '../types'

// ─── primitive guards ─────────────────────────────────────────────────────

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function isVec2Norm(value: unknown): value is Vec2Norm {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    isFiniteNumber(value[0]) &&
    isFiniteNumber(value[1])
  )
}

const ARROW_STYLES: ReadonlySet<ArrowStyle> = new Set([
  'straight',
  'dashed',
  'double',
  'curved',
])

function isArrowStyle(value: unknown): value is ArrowStyle {
  return typeof value === 'string' && ARROW_STYLES.has(value as ArrowStyle)
}

function isKeyframe(value: unknown): value is ArrowKeyframe {
  return (
    isObject(value) &&
    isFiniteNumber(value.tMs) &&
    isVec2Norm(value.start) &&
    isVec2Norm(value.end)
  )
}

/** Shared `VfxEffectBase` envelope check.  Effect kind discriminator is
 *  not enforced here — each per-kind parser checks `kind` first. */
function hasValidBaseShape(o: Record<string, unknown>): boolean {
  if (!isString(o.id) || o.id.length === 0) return false
  if (o.startMs !== undefined && !isFiniteNumber(o.startMs)) return false
  if (o.endMs !== undefined && !isFiniteNumber(o.endMs)) return false
  return true
}

// ─── per-kind parsers ─────────────────────────────────────────────────────

function parseArrow(o: Record<string, unknown>): ArrowEffect | null {
  if (
    !isVec2Norm(o.start) ||
    !isVec2Norm(o.end) ||
    !isString(o.color) ||
    !isFiniteNumber(o.width)
  ) {
    return null
  }
  if (o.style !== undefined && !isArrowStyle(o.style)) return null
  if (o.keyframes !== undefined) {
    if (!Array.isArray(o.keyframes)) return null
    if (!o.keyframes.every(isKeyframe)) return null
  }
  return o as unknown as ArrowEffect
}

function parseText(o: Record<string, unknown>): TextEffect | null {
  if (
    !isVec2Norm(o.pos) ||
    !isString(o.text) ||
    !isString(o.color) ||
    !isFiniteNumber(o.fontSize)
  ) {
    return null
  }
  return o as unknown as TextEffect
}

function parseZone(o: Record<string, unknown>): ZoneEffect | null {
  if (
    !Array.isArray(o.points) ||
    o.points.length < 1 ||
    !o.points.every(isVec2Norm) ||
    !isString(o.fill) ||
    !isString(o.stroke) ||
    !isFiniteNumber(o.strokeWidth)
  ) {
    return null
  }
  return o as unknown as ZoneEffect
}

function parseLine(o: Record<string, unknown>): LineEffect | null {
  if (
    !isVec2Norm(o.start) ||
    !isVec2Norm(o.end) ||
    !isString(o.color) ||
    !isFiniteNumber(o.width)
  ) {
    return null
  }
  if (o.style !== undefined && o.style !== 'solid' && o.style !== 'dashed') {
    return null
  }
  return o as unknown as LineEffect
}

function parseDistanceLine(
  o: Record<string, unknown>
): DistanceLineEffect | null {
  if (!isVec2Norm(o.a) || !isVec2Norm(o.b)) return null
  if (o.color !== undefined && !isString(o.color)) return null
  return o as unknown as DistanceLineEffect
}

function parseMagnifier(o: Record<string, unknown>): MagnifierEffect | null {
  if (
    !isVec2Norm(o.center) ||
    !isFiniteNumber(o.radius) ||
    !isFiniteNumber(o.zoom) ||
    !isString(o.border)
  ) {
    return null
  }
  return o as unknown as MagnifierEffect
}

function parseArrow3d(o: Record<string, unknown>): Arrow3dEffect | null {
  if (
    !isVec2Norm(o.start) ||
    !isVec2Norm(o.end) ||
    !isString(o.color) ||
    !isFiniteNumber(o.shaftWidthM)
  ) {
    return null
  }
  return o as unknown as Arrow3dEffect
}

/**
 * Dispatcher map indexed by effect `kind`.  Exhaustive over the
 * `VfxEffect` union — if a new kind is added to `types.ts` without a
 * matching parser, TypeScript will fail to compile this record (the
 * mapped type below enforces it).
 */
const PARSERS: {
  [K in VfxEffect['kind']]: (
    o: Record<string, unknown>
  ) => Extract<VfxEffect, { kind: K }> | null
} = {
  arrow: parseArrow,
  text: parseText,
  zone: parseZone,
  line: parseLine,
  distanceLine: parseDistanceLine,
  magnifier: parseMagnifier,
  arrow3d: parseArrow3d,
}

/**
 * Validate an arbitrary `unknown` (typically `JSON.parse(string)`)
 * against the `VfxEffect` union.  Returns the narrowed effect on
 * success, `null` on any shape mismatch.  Never throws.
 */
export function parseEffect(value: unknown): VfxEffect | null {
  if (!isObject(value)) return null
  if (!hasValidBaseShape(value)) return null
  const kind = value.kind
  if (typeof kind !== 'string') return null
  const parser = PARSERS[kind as VfxEffect['kind']]
  if (!parser) return null
  return parser(value)
}
