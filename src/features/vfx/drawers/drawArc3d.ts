import type { Arc3dEffect } from '../types'
import { strokeArrow } from './drawArrow'
import { fillTaperedRibbon } from './ribbon'
import { drawDistanceLabel, formatDistanceLabel } from './drawDistanceLabel'
import { drawShineTrail, shinePhase } from './drawShine'
import { sourceDims, type EffectDrawer, type GeometryContext } from './types'
import {
  fieldMToCanvas,
  localGroundScale,
  normToFieldM,
  type Homography,
} from '../lib/projection'
import { colorWithAlpha, darkenHex, withAlpha } from '../lib/hexColor'

/** Ground-line samples along the arc (more = smoother curve). */
const SAMPLES = 32

/**
 * "Lob" arrow arcing above the pitch — a 3D parabola for passes / crosses /
 * shots, styled like a broadcast Hawk-Eye graphic: a bold tapered ribbon that
 * grows from a thin launch to a wide, arrow-headed landing, with a dark ground
 * shadow tracing the flat trajectory below it (solid, or dashed when the arrow
 * is dashed). Projects the two ground endpoints to pitch metres, walks the
 * straight ground line, and lifts each sample by a parabola whose peak is
 * `arcHeightM` metres, scaled by the LOCAL pitch-to-pixel ratio so the arc is
 * tall near the camera and shallow far away.
 *
 * Falls back to a flat 2D arrow when calibration or the source size is missing,
 * so the effect stays visible if the user drew it before calibrating.
 */
export const drawArc3d: EffectDrawer<Arc3dEffect> = (ctx, effect, dctx) => {
  const { calibration, dims } = dctx
  const src = sourceDims(dctx)
  const reveal = Math.min(Math.max(dctx.reveal ?? 1, 0), 1)
  const fallback = () =>
    strokeArrow(
      ctx,
      {
        start: effect.start,
        end: effect.end,
        color: effect.color,
        width: 5,
        dashed: effect.dashed,
      },
      dims,
      reveal
    )
  const samples = sampleArc3dPx(effect, { dims, calibration, source: src })
  if (!samples) {
    fallback()
    return
  }
  const { apex, ground, startM, endM, nearScale } = samples

  // Progressive draw-in: keep only the first `reveal` fraction of the arc so
  // the ribbon grows along its trajectory, the arrowhead leading the tip.
  if (reveal < 1) {
    const keep = Math.max(2, Math.ceil((apex.length - 1) * reveal) + 1)
    apex.length = Math.min(apex.length, keep)
    ground.length = Math.min(ground.length, keep)
  }

  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'

  // Ground shadow: the flat trajectory beneath the arc. Solid dark line for a
  // solid lob, dashed for a dashed one — the depth cue in the Hawk-Eye look.
  ctx.strokeStyle = colorWithAlpha(darkenHex(effect.color), 0.5)
  ctx.lineWidth = 2
  if (effect.dashed) ctx.setLineDash([10, 8])
  ctx.beginPath()
  ground.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)))
  ctx.stroke()
  ctx.setLineDash([])

  const first = apex[0] ?? [0, 0]
  const last = apex[apex.length - 1] ?? first
  // Width scales with the near-end pitch ratio so it feels attached to the
  // shaft metres, in a bold-but-legible band.
  const shaftW = Math.min(
    Math.max(effect.shaftWidthM * nearScale * 0.6, 4),
    Math.max(dims.height * 0.03, 10)
  )
  const headLen = Math.max(shaftW * 2.6, 16)
  // Stop the shaft short of the tip so the arrowhead reads as a clean point.
  const prev = apex[apex.length - 2] ?? first
  const dxh = last[0] - prev[0]
  const dyh = last[1] - prev[1]
  const dl = Math.hypot(dxh, dyh) || 1
  const ux = dxh / dl
  const uy = dyh / dl

  const grad = ctx.createLinearGradient(first[0], first[1], last[0], last[1])
  grad.addColorStop(0, withAlpha(effect.color, 0.55))
  grad.addColorStop(1, withAlpha(effect.color, 1))

  if (effect.dashed) {
    // Dashed ribbon: a thick dashed stroke (round caps read as the rounded
    // dashes in the reference), gradient-lit, stopping short of the head.
    const shaft = apex.slice(0, -1)
    shaft.push([last[0] - ux * headLen * 0.9, last[1] - uy * headLen * 0.9])
    ctx.strokeStyle = grad
    ctx.lineWidth = shaftW
    ctx.setLineDash([shaftW * 1.7, shaftW * 1.2])
    ctx.beginPath()
    shaft.forEach(([x, y], i) =>
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)
    )
    ctx.stroke()
    ctx.setLineDash([])
  } else {
    // Solid ribbon: a tapered blade, thin at launch → full near landing.
    const shaft = apex.slice(0, -1)
    shaft.push([last[0] - ux * headLen * 0.8, last[1] - uy * headLen * 0.8])
    fillTaperedRibbon(ctx, shaft, shaftW * 0.4, shaftW, grad)
  }

  // Bold arrowhead at the landing, oriented along the final arc tangent.
  const headHalf = headLen * 0.6
  const bx = last[0] - ux * headLen
  const by = last[1] - uy * headLen
  const nxp = -uy
  const nyp = ux
  ctx.fillStyle = withAlpha(effect.color, 1)
  ctx.beginPath()
  ctx.moveTo(last[0], last[1])
  ctx.lineTo(bx + nxp * headHalf, by + nyp * headHalf)
  ctx.lineTo(bx - nxp * headHalf, by - nyp * headHalf)
  ctx.closePath()
  ctx.fill()

  // Shine rides the 3D arc in playback, paused editing and export.
  if (effect.shine && apex.length >= 2 && reveal >= 1) {
    const at = (progress: number): readonly [number, number] => {
      const fi = progress * (apex.length - 1)
      const i0 = Math.floor(fi)
      const i1 = Math.min(i0 + 1, apex.length - 1)
      const f = fi - i0
      const p0 = apex[i0] ?? first
      const p1 = apex[i1] ?? p0
      return [p0[0] + (p1[0] - p0[0]) * f, p0[1] + (p1[1] - p0[1]) * f]
    }
    drawShineTrail(
      ctx,
      at,
      shinePhase(dctx.animationMs ?? performance.now()),
      effect.shine,
      shaftW
    )
  }

  if (effect.showDistance && apex.length >= 2 && reveal >= 1) {
    const fi = (apex.length - 1) * 0.5
    const i0 = Math.floor(fi)
    const i1 = Math.min(i0 + 1, apex.length - 1)
    const f = fi - i0
    const p0 = apex[i0] ?? first
    const p1 = apex[i1] ?? p0
    const anchor: [number, number] = [
      p0[0] + (p1[0] - p0[0]) * f,
      p0[1] + (p1[1] - p0[1]) * f,
    ]
    const meters = Math.hypot(endM[0] - startM[0], endM[1] - startM[1])
    drawDistanceLabel(
      ctx,
      formatDistanceLabel(meters),
      anchor,
      dims,
      dctx.animationMs ?? performance.now()
    )
  }
  ctx.restore()
}

/**
 * The lob's arc and its ground shadow in canvas pixels, or null when there is
 * no calibration to project through (the drawer then paints a flat arrow).
 *
 * Shared by the drawer and the hit-test: the arc rises `4·h·t(1−t)` metres
 * above its ground line, which on a close camera is tens of pixels, so a
 * hit-test on the ground line alone missed the ribbon users actually see.
 */
export function sampleArc3dPx(
  effect: Arc3dEffect,
  ctx: Pick<GeometryContext, 'dims' | 'calibration' | 'source'> &
    Partial<Pick<GeometryContext, 'video'>>
): {
  apex: [number, number][]
  ground: [number, number][]
  /** Ground endpoints in pitch metres. */
  startM: [number, number]
  endM: [number, number]
  /** Pixels per metre at the launch point. */
  nearScale: number
} | null {
  const { calibration, dims } = ctx
  const src = sourceDims({ source: ctx.source, video: ctx.video ?? null })
  if (!calibration || !src || src.width <= 0 || src.height <= 0) return null
  const homography = calibration.homography as Homography
  const inverseHomography = calibration.inverseHomography as Homography
  const startM = normToFieldM(effect.start, homography, src)
  const endM = normToFieldM(effect.end, homography, src)
  if (!startM || !endM) return null

  const apex: [number, number][] = []
  const ground: [number, number][] = []
  for (let i = 0; i <= SAMPLES; i++) {
    const t = i / SAMPLES
    const gx = startM[0] + (endM[0] - startM[0]) * t
    const gy = startM[1] + (endM[1] - startM[1]) * t
    const base = fieldMToCanvas([gx, gy], inverseHomography, src, dims)
    if (!base) continue
    ground.push(base)
    // Parabola: peak arcHeightM at t = 0.5, zero at the ends. Lift straight up
    // in screen space, scaled by local px/metre → shrinks with distance.
    const h = 4 * effect.arcHeightM * t * (1 - t)
    const scale = localGroundScale([gx, gy], inverseHomography, src, dims)
    apex.push([base[0], base[1] - h * scale])
  }
  if (apex.length < 2) return null
  const nearScale = localGroundScale(startM, inverseHomography, src, dims)
  return { apex, ground, startM, endM, nearScale }
}
