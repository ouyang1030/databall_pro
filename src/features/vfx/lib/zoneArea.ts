import {
  applyHomography,
  type Mat3,
} from '@/features/tracking-ai/utils/homography'
import type { FieldCalibration } from '@/lib/bindings'
import type { Vec2Norm } from '../types'

const integerFormatters = new Map<string, Intl.NumberFormat>()
const EPSILON = 1e-9

function cross(a: Vec2Norm, b: Vec2Norm, c: Vec2Norm): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}

function onSegment(a: Vec2Norm, b: Vec2Norm, p: Vec2Norm): boolean {
  return (
    Math.abs(cross(a, b, p)) <= EPSILON &&
    p[0] >= Math.min(a[0], b[0]) - EPSILON &&
    p[0] <= Math.max(a[0], b[0]) + EPSILON &&
    p[1] >= Math.min(a[1], b[1]) - EPSILON &&
    p[1] <= Math.max(a[1], b[1]) + EPSILON
  )
}

function segmentsIntersect(
  a: Vec2Norm,
  b: Vec2Norm,
  c: Vec2Norm,
  d: Vec2Norm
): boolean {
  const abC = cross(a, b, c)
  const abD = cross(a, b, d)
  const cdA = cross(c, d, a)
  const cdB = cross(c, d, b)
  if (
    ((abC > EPSILON && abD < -EPSILON) || (abC < -EPSILON && abD > EPSILON)) &&
    ((cdA > EPSILON && cdB < -EPSILON) || (cdA < -EPSILON && cdB > EPSILON))
  ) {
    return true
  }
  return (
    onSegment(a, b, c) ||
    onSegment(a, b, d) ||
    onSegment(c, d, a) ||
    onSegment(c, d, b)
  )
}

/** True when non-neighbouring edges cross or touch. Area is deliberately
 * omitted for this ambiguous geometry instead of reporting algebraic area. */
export function polygonSelfIntersects(points: readonly Vec2Norm[]): boolean {
  const count = points.length
  if (count < 3) return true
  for (let i = 0; i < count; i++) {
    const a = points[i]
    const b = points[(i + 1) % count]
    if (!a || !b) continue
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) <= EPSILON) return true
    for (let j = i + 1; j < count; j++) {
      const c = points[j]
      const d = points[(j + 1) % count]
      if (!c || !d) continue
      const adjacent = i === j || (i + 1) % count === j || (j + 1) % count === i
      if (!adjacent && segmentsIntersect(a, b, c, d)) return true
    }
  }
  return false
}

/** Calibrated pitch-plane area of the currently resolved Zone polygon. */
export function fieldPolygonAreaM2(
  points: readonly Vec2Norm[],
  calibration: FieldCalibration | null,
  source: { width: number; height: number } | null
): number | null {
  if (
    points.length < 3 ||
    polygonSelfIntersects(points) ||
    !calibration ||
    !source ||
    source.width <= 0 ||
    source.height <= 0
  ) {
    return null
  }
  const homography = calibration.homography as Mat3
  const field = points.map(point =>
    applyHomography(homography, [
      point[0] * source.width,
      point[1] * source.height,
    ])
  )
  if (field.some(point => !point.every(Number.isFinite))) return null
  const twiceArea = field.reduce((sum, point, index) => {
    const next = field[(index + 1) % field.length] ?? point
    return sum + point[0] * next[1] - next[0] * point[1]
  }, 0)
  const area = Math.abs(twiceArea) / 2
  return area > 0.01 ? area : null
}

/** Standard even-odd containment test in normalized screen space. */
export function pointInPolygon(
  point: Vec2Norm,
  polygon: readonly Vec2Norm[]
): boolean {
  let inside = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]
    const b = polygon[j]
    if (!a || !b) continue
    if (onSegment(a, b, point)) return true
    const crosses =
      a[1] > point[1] !== b[1] > point[1] &&
      point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0]
    if (crosses) inside = !inside
  }
  return inside
}

function polygonCentroid(points: readonly Vec2Norm[]): Vec2Norm | null {
  let twiceArea = 0
  let weightedX = 0
  let weightedY = 0
  points.forEach((point, index) => {
    const next = points[(index + 1) % points.length] ?? point
    const weight = point[0] * next[1] - next[0] * point[1]
    twiceArea += weight
    weightedX += (point[0] + next[0]) * weight
    weightedY += (point[1] + next[1]) * weight
  })
  if (Math.abs(twiceArea) <= EPSILON) return null
  return [weightedX / (3 * twiceArea), weightedY / (3 * twiceArea)]
}

/** Stable interior label point: use the area centroid when possible; for a
 * concave polygon whose centroid falls outside, scan a few horizontal slices
 * and choose the midpoint of the widest interior interval. */
export function zoneInteriorLabelPoint(
  points: readonly Vec2Norm[]
): Vec2Norm | null {
  if (points.length < 3 || polygonSelfIntersects(points)) return null
  const centroid = polygonCentroid(points)
  if (centroid && pointInPolygon(centroid, points)) return centroid

  const ys = points.map(point => point[1])
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const fractions = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]
  let best: { point: Vec2Norm; width: number } | null = null
  for (const fraction of fractions) {
    const y = minY + (maxY - minY) * fraction
    const intersections: number[] = []
    points.forEach((a, index) => {
      const b = points[(index + 1) % points.length]
      if (!b || a[1] > y === b[1] > y) return
      intersections.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]))
    })
    intersections.sort((a, b) => a - b)
    for (let i = 0; i + 1 < intersections.length; i += 2) {
      const left = intersections[i]
      const right = intersections[i + 1]
      if (left === undefined || right === undefined) continue
      const width = right - left
      if (!best || width > best.width) {
        best = { point: [(left + right) / 2, y], width }
      }
    }
  }
  return best?.point ?? null
}

/** Compact integer square-metre label, localized without decimal places. */
export function formatSquareMeters(areaM2: number, locale?: string): string {
  const rounded = Math.round(areaM2)
  if (!locale) return `${rounded} m²`
  let formatter = integerFormatters.get(locale)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 })
    integerFormatters.set(locale, formatter)
  }
  return `${formatter.format(rounded)} m²`
}
