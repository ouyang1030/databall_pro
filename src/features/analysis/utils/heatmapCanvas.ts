import type { TeamSide } from '@/lib/bindings'
import { computeKDE } from './kde'

const PITCH_W = 105 // metres
const PITCH_H = 68
const PPM = 8 // canvas pixels a metre
const PADDING = 40 // canvas pixels around the pitch
const ARROW_H = 24 // for the direction of attack below it
const W = PITCH_W * PPM
const H = PITCH_H * PPM

export const HEATMAP_SIZE = {
  width: W + 2 * PADDING,
  height: H + 2 * PADDING + ARROW_H,
}
/** The density's own resolution. */
export const HEATMAP_GRID = { width: 210, height: 136 }

type Rgb = [number, number, number]
/** The shade of a relative density, transparent to dark. */
function shade(alpha: number, side: TeamSide | null): Rgb {
  const strong = 220 * alpha + 255 * (1 - alpha) * alpha
  if (side === 'home') return [strong, 38 * alpha, 38 * alpha]
  if (side === 'away') return [30 * alpha, 64 * alpha, strong]
  return [113 * alpha, 113 * alpha, 122 * alpha]
}
const opacity = (density: number) => Math.pow(density, 0.6)

/** The colours from none to most, as a map on the pitch shows them. */
export function heatmapScale(side: TeamSide | null): string {
  const stops = [0, 0.25, 0.5, 0.75, 1].map(density => {
    const alpha = opacity(density)
    const [r, g, b] = shade(alpha, side).map(Math.round)
    return `rgb(${r} ${g} ${b} / ${(alpha * 0.78).toFixed(2)})`
  })
  return `linear-gradient(to right, ${stops.join(', ')})`
}

function drawLines(ctx: CanvasRenderingContext2D) {
  ctx.strokeStyle = '#9CA3AF'
  ctx.lineWidth = 1.5
  ctx.strokeRect(0, 0, W, H)
  ctx.beginPath()
  ctx.moveTo(W / 2, 0)
  ctx.lineTo(W / 2, H)
  ctx.stroke()
  ctx.beginPath()
  ctx.arc(W / 2, H / 2, 9.15 * PPM, 0, Math.PI * 2)
  ctx.stroke()
  // Penalty and goal areas
  for (const [depth, width] of [
    [16.5 * PPM, 40.32 * PPM],
    [5.5 * PPM, 18.32 * PPM],
  ] as const) {
    ctx.strokeRect(0, (H - width) / 2, depth, width)
    ctx.strokeRect(W - depth, (H - width) / 2, depth, width)
  }
}

/** A pitch with where the points lie, the attack towards the right. */
export function drawHeatmap(
  ctx: CanvasRenderingContext2D,
  points: { x: number; y: number }[],
  side: TeamSide | null,
  bandwidth: number
) {
  ctx.fillStyle = '#FAFAFA'
  ctx.fillRect(0, 0, HEATMAP_SIZE.width, HEATMAP_SIZE.height)
  ctx.save()
  ctx.translate(PADDING, PADDING)
  ctx.fillStyle = '#F0F5F0'
  ctx.fillRect(0, 0, W, H)
  drawLines(ctx)

  // Spots and arcs, below the density only
  const spot = 11 * PPM
  ctx.fillStyle = '#9CA3AF'
  for (const x of [W / 2, spot, W - spot]) {
    ctx.beginPath()
    ctx.arc(x, H / 2, 3, 0, Math.PI * 2)
    ctx.fill()
  }
  const angle = Math.acos(5.5 / 9.15)
  for (const [x, turn] of [
    [spot, 0],
    [W - spot, Math.PI],
  ] as const) {
    ctx.beginPath()
    ctx.arc(x, H / 2, 9.15 * PPM, turn - angle, turn + angle)
    ctx.stroke()
  }

  const { width, height } = HEATMAP_GRID
  const density = computeKDE(points, PITCH_W, PITCH_H, width, height, bandwidth)
  if (density.max > 0) {
    const heat = document.createElement('canvas')
    heat.width = width
    heat.height = height
    const heatCtx = heat.getContext('2d')
    if (heatCtx) {
      const image = heatCtx.createImageData(width, height)
      density.grid.forEach((value, i) => {
        const alpha = opacity(value / density.max)
        image.data.set(
          [...shade(alpha, side), alpha * 200].map(Math.round),
          4 * i
        )
      })
      heatCtx.putImageData(image, 0, 0)
      ctx.save()
      ctx.globalCompositeOperation = 'multiply'
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(heat, 0, 0, W, H)
      ctx.restore()
      // On top again, so that they stay visible
      drawLines(ctx)
    }
  }

  if (side) {
    const y = H + 14
    const [from, to] = [W / 2 - 30, W / 2 + 30]
    ctx.strokeStyle = ctx.fillStyle = side === 'home' ? '#DC2626' : '#2563EB'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.moveTo(from, y)
    ctx.lineTo(to, y)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(to, y)
    ctx.lineTo(to - 10, y - 5)
    ctx.lineTo(to - 10, y + 5)
    ctx.closePath()
    ctx.fill()
  }
  ctx.restore()
}

/** Turned so that the player's team attacks to the right, as on the area map. */
export function attackingRight<P extends { x: number; y: number }>(
  points: P[],
  side: TeamSide | null
): { x: number; y: number }[] {
  const turn = side === 'away' ? -1 : 1
  return points.map(({ x, y }) => ({ x: turn * x, y: turn * y }))
}
