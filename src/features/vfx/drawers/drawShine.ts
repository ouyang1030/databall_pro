import type { ShineSpec } from '../types'

/** Loop period of the shine travel, in ms. Higher = slower travel. */
export const SHINE_PERIOD_MS = 2800

/**
 * Position fraction in [0, 1) of the shine's travel at time `nowMs` (a looping
 * clock). Eased ease-in-out (sine) so the marker accelerates out of the tail,
 * whips through the middle, then decelerates into the head — a slow-fast-slow
 * sweep rather than constant speed. Velocity is ~0 at both ends, which also
 * softens the loop wrap.
 */
export function shinePhase(nowMs: number): number {
  const linear = (nowMs % SHINE_PERIOD_MS) / SHINE_PERIOD_MS
  // Cubic ease-in-out makes the speed change unmistakable: it lingers near
  // the tail, accelerates through the middle, then settles into the head.
  return linear < 0.5
    ? 4 * linear * linear * linear
    : 1 - Math.pow(-2 * linear + 2, 3) / 2
}

export interface ShineTrailSample {
  t: number
  intensity: number
}

/**
 * Build a short luminous tail behind the leading shine point. The whole trail
 * fades at both ends of the arrow so the loop wraps without a visible jump.
 */
export function shineTrailSamples(
  phase: number,
  count = 9,
  span = 0.1
): ShineTrailSample[] {
  const clamped = Math.max(0, Math.min(1, phase))
  const fadeIn = smoothstep01(clamped / 0.07)
  const fadeOut = smoothstep01((1 - clamped) / 0.09)
  const endpointFade = fadeIn * fadeOut
  const samples: ShineTrailSample[] = []
  for (let index = count - 1; index >= 0; index--) {
    const offset = count > 1 ? (index / (count - 1)) * span : 0
    const t = clamped - offset
    if (t < 0) continue
    const tail = Math.pow(1 - index / Math.max(count, 1), 1.6)
    samples.push({ t, intensity: endpointFade * tail })
  }
  return samples
}

function smoothstep01(value: number): number {
  const t = Math.max(0, Math.min(1, value))
  return t * t * (3 - 2 * t)
}

/** Draw a continuous-looking glow trail along an arbitrary sampled path. */
export function drawShineTrail(
  ctx: CanvasRenderingContext2D,
  at: (t: number) => readonly [number, number],
  phase: number,
  spec: ShineSpec,
  width: number
): void {
  for (const sample of shineTrailSamples(phase)) {
    const [x, y] = at(sample.t)
    drawShineMarker(ctx, x, y, spec, width, sample.intensity)
  }
}

/**
 * Draw the shine marker (a glowing circle) at a screen point. Sized
 * relative to the stroke width; a soft glow (shadow) sells the "shine". The
 * marker travels along the shaft via the caller's phase → point mapping.
 */
export function drawShineMarker(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  spec: ShineSpec,
  width: number,
  intensity = 1
): void {
  // Radius tracks the effect's stroke width so the glow scales with the shaft:
  // a thin arrow gets a small shine, a thick one a big one. Kept close to the
  // stroke width (not a multiple of it) so the marker reads as a bead riding
  // the line rather than a blob swallowing it. A small floor keeps hairline
  // strokes from losing the marker entirely.
  const r = shineMarkerRadius(width, spec)
  ctx.save()
  const inheritedAlpha = ctx.globalAlpha
  const clampedIntensity = Math.max(0, Math.min(1, intensity))
  ctx.globalCompositeOperation = 'lighter'
  ctx.shadowColor = spec.color
  ctx.shadowBlur = r * 2.2
  ctx.fillStyle = spec.color
  ctx.globalAlpha = inheritedAlpha * 0.95 * clampedIntensity
  ctx.beginPath()
  ctx.arc(x, y, r, 0, Math.PI * 2)
  ctx.fill()
  // A second, tighter pass brightens the core for a crisp centre.
  ctx.shadowBlur = 0
  ctx.globalAlpha = inheritedAlpha * clampedIntensity
  ctx.beginPath()
  ctx.arc(x, y, r * 0.5, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

/** Pure sizing helper shared with tests and specialized arrow composites. */
export function shineMarkerRadius(width: number, spec: ShineSpec): number {
  return Math.max(width * 0.6, 2) * (spec.scale ?? 1)
}
