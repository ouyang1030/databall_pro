import type { Vec2Norm, VfxEffect } from '../types'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import type { TextBbox } from '../drawers/drawText'
import type { GeometryContext } from '../drawers/types'
import { toolFor } from '../tools'
import { designSpace } from './designSpace'
import { resolveDrawnGeometry } from './drawnGeometry'
import { effectsInPaintOrder } from './effectLayer'

/** What decides where effects are on this frame; `dims` comes separately. */
export type RuntimeHitTestContext = Partial<Omit<GeometryContext, 'dims'>>

/**
 * Convert a normalized point to absolute CSS pixels.  Hit-test logic
 * lives in pixel space so click tolerances are isotropic — see comment
 * on `hitTestEffects` for why we no longer reduce to a single normalized
 * tolerance scalar.
 */
export function toPixel(
  point: Vec2Norm,
  dims: VideoOverlayDimensions
): [number, number] {
  return [point[0] * dims.width, point[1] * dims.height]
}

/** Shortest distance from `p` to the line segment `a`–`b`. */
export function pointToSegmentDistance(
  p: Vec2Norm,
  a: Vec2Norm,
  b: Vec2Norm
): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const len2 = dx * dx + dy * dy
  if (len2 === 0) return Math.hypot(p[0] - a[0], p[1] - a[1])
  let t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2
  t = Math.max(0, Math.min(1, t))
  const projX = a[0] + t * dx
  const projY = a[1] + t * dy
  return Math.hypot(p[0] - projX, p[1] - projY)
}

/** Standard ray-casting point-in-polygon test. */
export function pointInPolygon(
  p: Vec2Norm,
  polygon: readonly Vec2Norm[]
): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const pi = polygon[i]
    const pj = polygon[j]
    if (!pi || !pj) continue
    const xi = pi[0]
    const yi = pi[1]
    const xj = pj[0]
    const yj = pj[1]
    const intersect =
      yi > p[1] !== yj > p[1] &&
      p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi
    if (intersect) inside = !inside
  }
  return inside
}

/**
 * Find the top-most effect under `point` (normalized [0,1]), or null if no
 * hit. Top-most means last in paint order (`effectsInPaintOrder`), and each
 * effect is tested where it is drawn on this frame (`resolveDrawnGeometry`),
 * not where it is stored. The returned effect is the stored one.
 *
 * `textBboxes` carries the pixel-space text/timer rectangles populated during
 * the latest draw frame (both need `measureText` to size correctly, so we can't
 * derive them from the effect alone).
 */
export function hitTestEffects(
  effects: readonly VfxEffect[],
  point: Vec2Norm,
  dims: VideoOverlayDimensions,
  textBboxes: ReadonlyMap<string, TextBbox>,
  /** Click forgiveness in CSS pixels for line/segment hits. */
  hitToleranceCSS = 8,
  /** Exact-frame inputs for effects whose geometry follows tracked players. */
  runtime?: RuntimeHitTestContext
): VfxEffect | null {
  // Descriptors hit-test in pixel space — see `toPixel` + the per-tool
  // implementations.  The previous reduce-to-normalized approach used
  // `tol = px / max(W, H)`, which gave anisotropic tolerance: a 1000×500
  // overlay let users click 8 px above a horizontal segment but only 4
  // px below the same segment.  Pixel-space distance compares apples
  // to apples.
  const [px, py] = toPixel(point, dims)
  // Descriptors work in the design space, like the drawers: a stroke's stored
  // width is as wide on screen as the design scale makes it.
  const design = designSpace(dims)
  const opts = { tolerance: hitToleranceCSS / design.scale, ...runtime }
  const geometry: GeometryContext = {
    dims: design.dims,
    detections: runtime?.detections ?? [],
    trackAnchorAt: runtime?.trackAnchorAt,
    calibration: runtime?.calibration ?? null,
    source: runtime?.source ?? null,
    video: runtime?.video ?? null,
    currentMs: runtime?.currentMs,
  }
  const ordered = effectsInPaintOrder(effects)

  for (let i = ordered.length - 1; i >= 0; i--) {
    const stored = ordered[i]
    if (!stored) continue
    const effect = resolveDrawnGeometry(stored, geometry)
    if (!effect) continue
    // Text, timers and player plates are measured during the draw pass rather
    // than stored on the effect, so they use the latest pixel-space bbox from
    // `textBboxes`. Handled here so descriptors don't need to know about the
    // map.
    if (
      effect.kind === 'text' ||
      effect.kind === 'timer' ||
      effect.kind === 'playerPlate'
    ) {
      const bbox = textBboxes.get(effect.id)
      if (
        bbox &&
        px >= bbox.x &&
        px <= bbox.x + bbox.w &&
        py >= bbox.y &&
        py <= bbox.y + bbox.h
      ) {
        return stored
      }
      continue
    }
    if (toolFor(effect).hitTest(effect, point, design.dims, opts)) {
      return stored
    }
  }
  return null
}
