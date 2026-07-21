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
