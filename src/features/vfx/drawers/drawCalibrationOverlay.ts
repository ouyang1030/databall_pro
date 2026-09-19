import type { FieldCalibration } from '@/lib/bindings'

import type { VideoOverlayDimensions } from '../components/VideoOverlay'

/**
 * Renders a yellow "tactical overlay" of the calibrated pitch onto the
 * canvas — sidelines, halfway line, penalty boxes, goal areas, center
 * circle, and the three central spots. Each line lives in field-meter
 * coordinates and is projected back to source-pixel space via the
 * calibration's `inverseHomography`, then mapped from source pixels to
 * the canvas's CSS-pixel dimensions (the context carries the DPR scale).
 *
 * Field model is FIFA standard (105 × 68 m) but the actual length / width
 * are read off `calibration.fieldCorners` so non-FIFA pitches (futsal,
 * 7-a-side, training grids) render correctly as long as the corners are
 * in the same coordinate frame the homography was solved for.
 */
export function drawCalibrationOverlay(
  ctx: CanvasRenderingContext2D,
  calibration: FieldCalibration,
  sourceSize: { width: number; height: number },
  dims: VideoOverlayDimensions
): void {
  const corners = calibration.fieldCorners
  const L = Math.max(...corners.map(p => p[0]))
  const W = Math.max(...corners.map(p => p[1]))
  if (!(L > 0) || !(W > 0)) return
  if (!sourceSize.width || !sourceSize.height) return

  const H = calibration.inverseHomography
  const sx = dims.width / sourceSize.width
  const sy = dims.height / sourceSize.height

  /** Field meters → canvas-pixel (px, py). */
  const project = (fx: number, fy: number): [number, number] => {
    const denom = H[6] * fx + H[7] * fy + H[8]
    if (Math.abs(denom) < 1e-9) return [Number.NaN, Number.NaN]
    const x = (H[0] * fx + H[1] * fy + H[2]) / denom
    const y = (H[3] * fx + H[4] * fy + H[5]) / denom
    return [x * sx, y * sy]
  }

  const segment = (x1: number, y1: number, x2: number, y2: number) => {
    const [ax, ay] = project(x1, y1)
    const [bx, by] = project(x2, y2)
    if (
      !Number.isFinite(ax) ||
      !Number.isFinite(ay) ||
      !Number.isFinite(bx) ||
      !Number.isFinite(by)
    ) {
      return
    }
    ctx.beginPath()
    ctx.moveTo(ax, ay)
    ctx.lineTo(bx, by)
    ctx.stroke()
  }

  /** Approximate a circle / arc as `segs` chords so it survives the
   *  perspective projection (a true ellipse needs more work). */
  const circle = (
    cxField: number,
    cyField: number,
    radius: number,
    segs = 48,
    startTheta = 0,
    endTheta = Math.PI * 2
  ) => {
    ctx.beginPath()
    let started = false
    for (let i = 0; i <= segs; i++) {
      const theta = startTheta + ((endTheta - startTheta) * i) / segs
      const fx = cxField + radius * Math.cos(theta)
      const fy = cyField + radius * Math.sin(theta)
      const [px, py] = project(fx, fy)
      if (!Number.isFinite(px) || !Number.isFinite(py)) continue
      if (!started) {
        ctx.moveTo(px, py)
        started = true
      } else ctx.lineTo(px, py)
    }
    ctx.stroke()
  }

  const PA_DEPTH = 16.5
  const PA_HALF = 20.16
  const GA_DEPTH = 5.5
  const GA_HALF = 9.16
  const PEN_SPOT = 11
  const PA_ARC = 9.15
  const arcHalfAngle = Math.acos((PA_DEPTH - PEN_SPOT) / PA_ARC)

  // All pitch line geometry in one place so it can be stroked twice: a dark
  // wide "halo" pass underneath for legibility over bright stripes / crowd,
  // then the bright pitch line on top.
  const strokePitch = () => {
    // Boundary
    segment(0, 0, L, 0)
    segment(L, 0, L, W)
    segment(L, W, 0, W)
    segment(0, W, 0, 0)
    // Halfway line
    segment(L / 2, 0, L / 2, W)
    // Penalty areas (16.5 m deep)
    segment(0, W / 2 - PA_HALF, PA_DEPTH, W / 2 - PA_HALF)
    segment(PA_DEPTH, W / 2 - PA_HALF, PA_DEPTH, W / 2 + PA_HALF)
    segment(PA_DEPTH, W / 2 + PA_HALF, 0, W / 2 + PA_HALF)
    segment(L, W / 2 - PA_HALF, L - PA_DEPTH, W / 2 - PA_HALF)
    segment(L - PA_DEPTH, W / 2 - PA_HALF, L - PA_DEPTH, W / 2 + PA_HALF)
    segment(L - PA_DEPTH, W / 2 + PA_HALF, L, W / 2 + PA_HALF)
    // Goal areas (5.5 m deep)
    segment(0, W / 2 - GA_HALF, GA_DEPTH, W / 2 - GA_HALF)
    segment(GA_DEPTH, W / 2 - GA_HALF, GA_DEPTH, W / 2 + GA_HALF)
    segment(GA_DEPTH, W / 2 + GA_HALF, 0, W / 2 + GA_HALF)
    segment(L, W / 2 - GA_HALF, L - GA_DEPTH, W / 2 - GA_HALF)
    segment(L - GA_DEPTH, W / 2 - GA_HALF, L - GA_DEPTH, W / 2 + GA_HALF)
    segment(L - GA_DEPTH, W / 2 + GA_HALF, L, W / 2 + GA_HALF)
    // Center circle + penalty arcs ("the D" — only the part outside the box)
    circle(L / 2, W / 2, 9.15)
    circle(PEN_SPOT, W / 2, PA_ARC, 16, -arcHalfAngle, arcHalfAngle)
    circle(
      L - PEN_SPOT,
      W / 2,
      PA_ARC,
      16,
      Math.PI - arcHalfAngle,
      Math.PI + arcHalfAngle
    )
  }

  // amber-300, semi-transparent so the grass reads THROUGH the lines (a
  // painted-on look) rather than an opaque overlay sitting on top. A thin
  // stroke + a faint (not heavy) dark halo keeps it legible over bright stripes
  // without the "sticker" feel.
  const LINE_COLOR = 'rgba(253, 224, 71, 0.62)'
  // CSS pixels — the context is already scaled by devicePixelRatio.
  const baseWidth = 1.1

  const dot = (fx: number, fy: number) => {
    const [x, y] = project(fx, fy)
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    const r = 2
    ctx.beginPath()
    ctx.arc(x, y, r + 0.75, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.3)'
    ctx.fill()
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(253, 224, 71, 0.8)'
    ctx.fill()
  }

  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  // Pass 1 — faint dark halo underneath for contrast (kept light so the lines
  // sit IN the grass rather than on top of it).
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)'
  ctx.lineWidth = baseWidth + 1
  strokePitch()

  // Pass 2 — bright pitch lines on top.
  ctx.strokeStyle = LINE_COLOR
  ctx.lineWidth = baseWidth
  strokePitch()

  // Center + penalty spots, on top (each haloed inside `dot`).
  dot(L / 2, W / 2)
  dot(PEN_SPOT, W / 2)
  dot(L - PEN_SPOT, W / 2)

  ctx.restore()
}
