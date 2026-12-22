/**
 * Tapered-ribbon fill — the shared primitive behind the "speed" arrow and the
 * lob arc. Given a pixel-space centreline it builds a closed polygon whose
 * half-width grows from `startHalf` (thin tail) to `endHalf` (full near the
 * head), then fills it with `fillStyle` (typically a start→end alpha
 * gradient). The taper + gradient are what read as motion / speed.
 */
export function fillTaperedRibbon(
  ctx: CanvasRenderingContext2D,
  points: readonly (readonly [number, number])[],
  startHalf: number,
  endHalf: number,
  fillStyle: string | CanvasGradient
): void {
  const n = points.length
  if (n < 2) return

  const left: [number, number][] = []
  const right: [number, number][] = []
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / (n - 1) : 0
    const half = startHalf + (endHalf - startHalf) * t
    // Local tangent from the neighbouring samples (central difference).
    const prev = points[Math.max(0, i - 1)] as readonly [number, number]
    const next = points[Math.min(n - 1, i + 1)] as readonly [number, number]
    const tx = next[0] - prev[0]
    const ty = next[1] - prev[1]
    const tl = Math.hypot(tx, ty) || 1
    // Left normal.
    const nx = -ty / tl
    const ny = tx / tl
    const p = points[i] as readonly [number, number]
    left.push([p[0] + nx * half, p[1] + ny * half])
    right.push([p[0] - nx * half, p[1] - ny * half])
  }

  ctx.beginPath()
  const l0 = left[0] as [number, number]
  ctx.moveTo(l0[0], l0[1])
  for (let i = 1; i < n; i++) {
    const l = left[i] as [number, number]
    ctx.lineTo(l[0], l[1])
  }
  for (let i = n - 1; i >= 0; i--) {
    const r = right[i] as [number, number]
    ctx.lineTo(r[0], r[1])
  }
  ctx.closePath()
  ctx.fillStyle = fillStyle
  ctx.fill()
}

/** The point `fraction` of the way along a polyline, counted in samples. */
export function polylinePointAt(
  points: readonly (readonly [number, number])[],
  fraction: number
): [number, number] {
  const position = Math.min(Math.max(fraction, 0), 1) * (points.length - 1)
  const index = Math.floor(position)
  const from = points[index] ?? points[0] ?? [0, 0]
  const to = points[index + 1] ?? from
  const rest = position - index
  return [
    from[0] + (to[0] - from[0]) * rest,
    from[1] + (to[1] - from[1]) * rest,
  ]
}

/** The first `fraction` of a polyline, ending between two samples if it falls
 *  there — a growing line's tip moves every frame, not once per sample. */
export function polylineStart(
  points: readonly (readonly [number, number])[],
  fraction: number
): [number, number][] {
  const position = Math.min(Math.max(fraction, 0), 1) * (points.length - 1)
  const whole = points
    .slice(0, Math.floor(position) + 1)
    .map((p): [number, number] => [p[0], p[1]])
  if (position > Math.floor(position)) {
    whole.push(polylinePointAt(points, fraction))
  }
  return whole
}

/** A polyline without its last `distance` pixels, following its own bend. */
export function trimPolylineEnd(
  points: readonly (readonly [number, number])[],
  distance: number
): [number, number][] {
  const kept = points.map((p): [number, number] => [p[0], p[1]])
  let left = distance
  while (kept.length > 1 && left > 0) {
    const end = kept[kept.length - 1] as [number, number]
    const before = kept[kept.length - 2] as [number, number]
    const length = Math.hypot(end[0] - before[0], end[1] - before[1])
    kept.pop()
    if (length > left) {
      const t = left / length
      kept.push([
        end[0] + (before[0] - end[0]) * t,
        end[1] + (before[1] - end[1]) * t,
      ])
    }
    left -= length
  }
  return kept
}

/** Sample a quadratic bézier (start, control, end) into `n + 1` pixel points. */
export function sampleQuadratic(
  x1: number,
  y1: number,
  cx: number,
  cy: number,
  x2: number,
  y2: number,
  n = 24
): [number, number][] {
  const pts: [number, number][] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const mt = 1 - t
    pts.push([
      mt * mt * x1 + 2 * mt * t * cx + t * t * x2,
      mt * mt * y1 + 2 * mt * t * cy + t * t * y2,
    ])
  }
  return pts
}
