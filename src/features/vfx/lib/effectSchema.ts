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
  Arc3dEffect,
  Arrow3dEffect,
  ArrowEffect,
  ArrowKeyframe,
  ArrowStyle,
  HoldSegment,
  FormationAreaEffect,
  FreeFormEffect,
  LinkedRingsEffect,
  MagnifierEffect,
  ManMarkEffect,
  MovePlayerEffect,
  SpotlightEffect,
  TerrainLineEffect,
  TextEffect,
  TimerEffect,
  TimerSegment,
  VisionConeEffect,
  Vec2Norm,
  VfxEffect,
  ZoneEffect,
} from '../types'
import { isTrackedPlayerRingStyle } from './trackedPlayerRing'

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
  if (o.trackId !== undefined && !isFiniteNumber(o.trackId)) return false
  if (o.holdId !== undefined && (!isString(o.holdId) || o.holdId.length === 0))
    return false
  return true
}

// ─── per-kind parsers ─────────────────────────────────────────────────────

const ARROW_HEADS = new Set(['single', 'double', 'none'])

/** Validate an optional `ShineSpec` field; returns true if the value is absent
 *  or a well-formed shine. */
function isValidShine(value: unknown): boolean {
  if (value === undefined) return true
  if (!isObject(value)) return false
  if (value.shape !== 'circle') return false
  if (!isString(value.color)) return false
  if (
    value.scale !== undefined &&
    (!isFiniteNumber(value.scale) || value.scale < 0.25 || value.scale > 2)
  ) {
    return false
  }
  return true
}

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
  if (
    o.head !== undefined &&
    (typeof o.head !== 'string' || !ARROW_HEADS.has(o.head))
  ) {
    return null
  }
  if (o.dashed !== undefined && typeof o.dashed !== 'boolean') return null
  if (o.wavy !== undefined && typeof o.wavy !== 'boolean') return null
  if (o.showDistance !== undefined && typeof o.showDistance !== 'boolean') {
    return null
  }
  if (o.mid !== undefined && !isVec2Norm(o.mid)) return null
  if (!isValidShine(o.shine)) return null
  if (o.keyframes !== undefined) {
    if (!Array.isArray(o.keyframes)) return null
    if (!o.keyframes.every(isKeyframe)) return null
  }
  return o as unknown as ArrowEffect
}

function parseFreeForm(o: Record<string, unknown>): FreeFormEffect | null {
  if (
    o.trackId !== undefined ||
    !Array.isArray(o.points) ||
    o.points.length < 2 ||
    !o.points.every(isVec2Norm) ||
    !isString(o.color) ||
    !isFiniteNumber(o.width) ||
    o.width <= 0
  ) {
    return null
  }
  return o as unknown as FreeFormEffect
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

function isTimerSegment(value: unknown): value is TimerSegment {
  return (
    isObject(value) &&
    isFiniteNumber(value.startMs) &&
    value.startMs >= 0 &&
    (value.endMs === undefined ||
      (isFiniteNumber(value.endMs) && value.endMs >= value.startMs))
  )
}

function parseTimer(o: Record<string, unknown>): TimerEffect | null {
  if (
    o.trackId !== undefined ||
    !isVec2Norm(o.pos) ||
    !isString(o.color) ||
    !isFiniteNumber(o.fontSize) ||
    o.fontSize <= 0 ||
    !Array.isArray(o.segments) ||
    !o.segments.every(isTimerSegment)
  ) {
    return null
  }

  for (let i = 0; i < o.segments.length; i++) {
    const segment = o.segments[i]
    const previous = o.segments[i - 1]
    if (!isTimerSegment(segment)) return null
    if (segment.endMs === undefined && i !== o.segments.length - 1) return null
    if (
      previous &&
      isTimerSegment(previous) &&
      (previous.endMs === undefined || segment.startMs < previous.endMs)
    ) {
      return null
    }
  }
  return o as unknown as TimerEffect
}

/** PNG signature (89 50 4E 47 0D 0A 1A 0A) encoded at the data URL start. */
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,iVBORw0KGgo'
const MAX_CUTOUT_DATA_URL_LENGTH = 5_000_000

function isUnitVec2(value: unknown): value is Vec2Norm {
  return (
    isVec2Norm(value) &&
    value[0] >= 0 &&
    value[0] <= 1 &&
    value[1] >= 0 &&
    value[1] <= 1
  )
}

function parseMovePlayer(o: Record<string, unknown>): MovePlayerEffect | null {
  if (
    o.trackId !== undefined ||
    !isVec2Norm(o.source) ||
    !isVec2Norm(o.target) ||
    !isString(o.cutoutDataUrl) ||
    !o.cutoutDataUrl.startsWith(PNG_DATA_URL_PREFIX) ||
    o.cutoutDataUrl.length <= PNG_DATA_URL_PREFIX.length ||
    o.cutoutDataUrl.length > MAX_CUTOUT_DATA_URL_LENGTH ||
    !isUnitVec2(o.cutoutSize) ||
    o.cutoutSize[0] <= 0 ||
    o.cutoutSize[1] <= 0 ||
    !isUnitVec2(o.cutoutAnchor) ||
    !isString(o.arrowColor) ||
    !isFiniteNumber(o.arrowWidth) ||
    o.arrowWidth <= 0
  ) {
    return null
  }
  return o as unknown as MovePlayerEffect
}

function parseZone(o: Record<string, unknown>): ZoneEffect | null {
  if (
    o.trackId !== undefined ||
    o.fill !== undefined ||
    !Array.isArray(o.points) ||
    o.points.length < 1 ||
    !o.points.every(isVec2Norm) ||
    !isString(o.color) ||
    !isString(o.stroke) ||
    !isFiniteNumber(o.strokeWidth)
  ) {
    return null
  }
  if (
    o.fillStyle !== undefined &&
    o.fillStyle !== 'solid' &&
    o.fillStyle !== 'striped'
  ) {
    return null
  }
  // Optional grass-lock field coords: if present, must be one 2-tuple per vertex.
  if (o.pointsField !== undefined) {
    if (
      !Array.isArray(o.pointsField) ||
      o.pointsField.length !== o.points.length ||
      !o.pointsField.every(isVec2Norm)
    ) {
      return null
    }
  }
  if (o.pointTrackIds !== undefined) {
    if (
      !Array.isArray(o.pointTrackIds) ||
      o.pointTrackIds.length !== o.points.length ||
      !o.pointTrackIds.every(
        trackId =>
          trackId === null ||
          (isFiniteNumber(trackId) && Number.isInteger(trackId))
      )
    ) {
      return null
    }
  }
  if (o.shineColor !== undefined && !isString(o.shineColor)) return null
  if (o.showDistance !== undefined && typeof o.showDistance !== 'boolean') {
    return null
  }
  if (o.showArea !== undefined && typeof o.showArea !== 'boolean') return null
  return o as unknown as ZoneEffect
}

function parseManMark(o: Record<string, unknown>): ManMarkEffect | null {
  if (
    !isFiniteNumber(o.defenderTrackId) ||
    !isFiniteNumber(o.attackerTrackId)
  ) {
    return null
  }
  if (o.showDistance !== undefined && typeof o.showDistance !== 'boolean') {
    return null
  }
  if (o.tracking !== undefined && typeof o.tracking !== 'boolean') return null
  if (o.defenderCenter !== undefined && !isVec2Norm(o.defenderCenter)) {
    return null
  }
  if (o.attackerCenter !== undefined && !isVec2Norm(o.attackerCenter)) {
    return null
  }
  if (!isTrackedPlayerRingStyle(o.ringStyle)) return null
  if (
    o.tracking === false &&
    (!isVec2Norm(o.defenderCenter) || !isVec2Norm(o.attackerCenter))
  ) {
    return null
  }
  return o as unknown as ManMarkEffect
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

function parseLinkedRings(
  o: Record<string, unknown>
): LinkedRingsEffect | null {
  if (
    !Array.isArray(o.nodes) ||
    o.nodes.length < 2 ||
    !isString(o.color) ||
    !isFiniteNumber(o.radiusM)
  ) {
    return null
  }
  for (const n of o.nodes) {
    if (!isObject(n) || !isVec2Norm(n.center)) return null
    if (n.trackId !== undefined && !isFiniteNumber(n.trackId)) return null
  }
  if (o.showDistance !== undefined && typeof o.showDistance !== 'boolean') {
    return null
  }
  if (!isTrackedPlayerRingStyle(o.ringStyle)) return null
  return o as unknown as LinkedRingsEffect
}

function parseFormationArea(
  o: Record<string, unknown>
): FormationAreaEffect | null {
  if (
    o.fill !== undefined ||
    !Array.isArray(o.nodes) ||
    o.nodes.length < 3 ||
    !isString(o.color) ||
    !isFiniteNumber(o.radiusM)
  ) {
    return null
  }
  for (const n of o.nodes) {
    if (!isObject(n) || !isVec2Norm(n.center)) return null
    if (n.trackId !== undefined && !isFiniteNumber(n.trackId)) return null
  }
  if (o.showDistance !== undefined && typeof o.showDistance !== 'boolean') {
    return null
  }
  if (!isTrackedPlayerRingStyle(o.ringStyle)) return null
  return o as unknown as FormationAreaEffect
}

function parseTerrainLine(
  o: Record<string, unknown>
): TerrainLineEffect | null {
  if (
    !isVec2Norm(o.a) ||
    !isVec2Norm(o.b) ||
    !isString(o.color) ||
    !isFiniteNumber(o.width)
  ) {
    return null
  }
  if (o.aField !== undefined && !isVec2Norm(o.aField)) return null
  if (o.bField !== undefined && !isVec2Norm(o.bField)) return null
  return o as unknown as TerrainLineEffect
}

function parseVisionCone(o: Record<string, unknown>): VisionConeEffect | null {
  if (
    !isVec2Norm(o.apex) ||
    !isVec2Norm(o.left) ||
    !isVec2Norm(o.right) ||
    !isString(o.color)
  ) {
    return null
  }
  return o as unknown as VisionConeEffect
}

function parseSpotlight(o: Record<string, unknown>): SpotlightEffect | null {
  if (
    !isVec2Norm(o.center) ||
    (o.variant !== 'ring' && o.variant !== 'beam') ||
    !isString(o.color) ||
    !isFiniteNumber(o.radiusM)
  ) {
    return null
  }
  if (o.trail !== undefined) {
    if (!isObject(o.trail)) return null
    if (
      !isFiniteNumber(o.trail.durationMs) ||
      o.trail.durationMs <= 0 ||
      o.trail.durationMs > 60_000
    ) {
      return null
    }
  }
  if (!isTrackedPlayerRingStyle(o.ringStyle)) return null
  return o as unknown as SpotlightEffect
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

function parseArc3d(o: Record<string, unknown>): Arc3dEffect | null {
  if (
    !isVec2Norm(o.start) ||
    !isVec2Norm(o.end) ||
    !isString(o.color) ||
    !isFiniteNumber(o.arcHeightM) ||
    !isFiniteNumber(o.shaftWidthM)
  ) {
    return null
  }
  if (o.dashed !== undefined && typeof o.dashed !== 'boolean') return null
  if (o.showDistance !== undefined && typeof o.showDistance !== 'boolean') {
    return null
  }
  if (!isValidShine(o.shine)) return null
  return o as unknown as Arc3dEffect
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
  freeForm: parseFreeForm,
  text: parseText,
  timer: parseTimer,
  movePlayer: parseMovePlayer,
  zone: parseZone,
  magnifier: parseMagnifier,
  arrow3d: parseArrow3d,
  arc3d: parseArc3d,
  manMark: parseManMark,
  spotlight: parseSpotlight,
  linkedRings: parseLinkedRings,
  formationArea: parseFormationArea,
  terrainLine: parseTerrainLine,
  visionCone: parseVisionCone,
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

// ─── freeze-frame holds payload ───────────────────────────────────────────

/** Version stamped into the per-clip holds blob. Bump on breaking shape
 *  changes; older readers ignore unknown versions (→ "no holds"). */
export const HOLDS_PAYLOAD_VERSION = 1

/** Serialize the per-clip hold segments for SQLite. */
export function serializeHoldsPayload(holds: readonly HoldSegment[]): string {
  return JSON.stringify({ version: HOLDS_PAYLOAD_VERSION, holds })
}

function parseHoldSegment(value: unknown): HoldSegment | null {
  if (!isObject(value)) return null
  if (!isString(value.id) || value.id.length === 0) return null
  if (!isFiniteNumber(value.sourceMs) || value.sourceMs < 0) return null
  if (!isFiniteNumber(value.holdDurationMs) || value.holdDurationMs <= 0)
    return null
  return {
    id: value.id,
    sourceMs: value.sourceMs,
    holdDurationMs: value.holdDurationMs,
  }
}

/**
 * Validate a per-clip holds blob (`JSON.parse` of the stored payload).
 * Malformed rows and unknown versions degrade to "no holds" rather than
 * failing the clip load; individually invalid segments are skipped.
 */
export function parseHoldsPayload(value: unknown): HoldSegment[] {
  if (!isObject(value)) return []
  if (value.version !== HOLDS_PAYLOAD_VERSION) return []
  if (!Array.isArray(value.holds)) return []
  const out: HoldSegment[] = []
  for (const raw of value.holds) {
    const hold = parseHoldSegment(raw)
    if (hold) out.push(hold)
  }
  return out
}
