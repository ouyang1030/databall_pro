import type { ArrowEffect, ArrowHead, ArrowStyle, Vec2Norm } from '../types'
import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { interpolateArrowAt } from '../lib/interpolation'
import { fieldMeterDistance } from '../lib/fieldDistance'
import { withAlpha } from '../lib/hexColor'
import { drawDistanceLabel, formatDistanceLabel } from './drawDistanceLabel'
import { drawShineTrail, shinePhase } from './drawShine'
import { paintAboveOccluders } from './effectLayers'
import { clearShadow, setShadow, type CanvasShadow } from './shadow'
import { sourceDims, type EffectDrawer } from './types'

/** Linear blend of two normalized points at fraction `t`. */
function lerpNorm(a: Vec2Norm, b: Vec2Norm, t: number): Vec2Norm {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

/** Point on a quadratic bézier (normalized control `p1`) at parameter `t`. */
function quadPointNorm(
  p0: Vec2Norm,
  p1: Vec2Norm,
  p2: Vec2Norm,
  t: number
): Vec2Norm {
  const mt = 1 - t
  return [
    mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
    mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
  ]
}

const ARROW_HEAD_ANGLE = Math.PI / 7
/** How far the base notch is pulled toward the tip, as a fraction of head
 *  length. < 1 gives the head concave swept-back barbs instead of a flat base
 *  — a sleeker, more modern broadcast arrowhead. */
const ARROW_HEAD_NOTCH = 0.64
/** Legacy 'curved' bow magnitude as a fraction of shaft length. */
const CURVE_BOW = 0.18

/**
 * Primitive params understood by the actual stroke pipeline.  Used
 * internally by `drawArrow` (effect path) and by callers that want to
 * stroke an arrow without first having a full `ArrowEffect` — most
 * notably the live preview overlay during a drag.
 */
export interface ArrowStroke {
  start: readonly [number, number]
  end: readonly [number, number]
  color: string
  width: number
  /** LEGACY variant — resolved onto head/dashed/mid when those are unset. */
  style?: ArrowStyle
  /** Arrowhead placement; default 'single'. */
  head?: ArrowHead
  /** Dashed shaft; default false. */
  dashed?: boolean
  /** Wavy ("dribble") shaft; default false. Overrides `mid`. */
  wavy?: boolean
  /** Curve control point (normalized). Absent = straight shaft. */
  mid?: Vec2Norm
}

/** The resolved visual parameters an arrow renders with. */
export interface ArrowLook {
  head: ArrowHead
  dashed: boolean
  wavy: boolean
  /** Normalized control point, or null for a straight shaft. Always null
   *  when `wavy` (the dribble sine-wave supersedes a smooth curve). */
  mid: Vec2Norm | null
}

/**
 * Merge the split fields with the legacy `style` variant. Split fields win
 * when present; a legacy 'curved' arrow synthesizes the same fixed bow the
 * old drawer used, so persisted arrows render unchanged.
 */
export function resolveArrowLook(arrow: {
  start: readonly [number, number]
  end: readonly [number, number]
  style?: ArrowStyle
  head?: ArrowHead
  dashed?: boolean
  wavy?: boolean
  mid?: Vec2Norm
}): ArrowLook {
  const head = arrow.head ?? (arrow.style === 'double' ? 'double' : 'single')
  const dashed = arrow.dashed ?? arrow.style === 'dashed'
  const wavy = arrow.wavy ?? false
  let mid: Vec2Norm | null = wavy ? null : (arrow.mid ?? null)
  if (!wavy && !mid && arrow.style === 'curved') {
    mid = legacyCurveMid(arrow.start, arrow.end)
  }
  return { head, dashed, wavy, mid }
}

/** The fixed perpendicular bow the legacy 'curved' style rendered with. */
export function legacyCurveMid(
  start: readonly [number, number],
  end: readonly [number, number]
): Vec2Norm {
  const dx = end[0] - start[0]
  const dy = end[1] - start[1]
  const len = Math.hypot(dx, dy)
  if (len < 1e-6) return [start[0], start[1]]
  return [
    (start[0] + end[0]) / 2 + (-dy / len) * len * CURVE_BOW,
    (start[1] + end[1]) / 2 + (dx / len) * len * CURVE_BOW,
  ]
}

/** Arrowhead length in px — same size for every arrow shape. Scales gently with
 *  width so the thick preset doesn't get an oversized head. */
function arrowHeadLen(width: number, len: number): number {
  return Math.min(width * 2.6 + 6, len * 0.55)
}

/**
 * Dribble (wavy) arrows stroke a touch thinner than their nominal width so the
 * thick preset doesn't read as chunky against the straight arrow. The shaft
 * stroke, the arrowhead, and the shine marker all size off this so they stay
 * in proportion.
 */
const WAVY_WIDTH_SCALE = 0.82
function wavyWidth(width: number): number {
  return width * WAVY_WIDTH_SCALE
}

/** The dribble head strokes a touch bigger than its shaft-scaled size would
 *  give, so the flat head reads clearly at the end of the ripple. The scale
 *  lands the medium preset at ~15.4px — the midpoint between the un-bumped
 *  (14.5) and the earlier 1.12-bumped (16.2) sizes. A max keeps the thick
 *  preset's head from growing oversized. */
const DRIBBLE_HEAD_SCALE = 1.06
const DRIBBLE_HEAD_MAX = 20
function wavyHeadLen(wWidth: number, len: number): number {
  return Math.min(
    arrowHeadLen(wWidth, len) * DRIBBLE_HEAD_SCALE,
    DRIBBLE_HEAD_MAX
  )
}

/**
 * Build a sampler for a point along the dribble (wavy) shaft, parameter `t`
 * in [0, 1] running from tail to head-base. Shared by the shaft stroke and
 * the shine marker so the shine rides the same ripple (curving forward around
 * the wave) instead of cutting straight across the chord. Exposes `cycles`
 * so the stroke can pick a matching step count.
 */
function makeWavyShaft(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  width: number,
  headLen: number,
  hasEndHead: boolean
): {
  cycles: number
  at: (t: number) => [number, number]
  /** How far the arrowhead's tip lies beyond the end of the shaft. */
  headReach: number
} {
  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.hypot(dx, dy)
  const ux = dx / len
  const uy = dy / len
  const nx = -uy
  const ny = ux
  const headBack = hasEndHead ? headLen * 0.9 : 0
  const pathLen = Math.max(len - headBack, len * 0.2)
  // Dribble reads as a small, tight ripple — kept smaller than the shaft so it
  // looks like ball-carrying, not a big wave. An integer cycle count keeps both
  // ends on the baseline.
  const amp = Math.min(Math.max(len * 0.025, 3.5), Math.max(width * 2, 8))
  const wavelength = Math.max(amp * 2.2, 9)
  // The ripple starts right at the anchored base (no tail lead-in), and only
  // straightens out just before the arrowhead: a short straight lead-out so the
  // wave settles onto the chord and the flat head attaches cleanly along the
  // line ("引出的直线连着箭头"). Scales with width — thin arrows get a shorter
  // lead so it stays in proportion to the slimmer line.
  const headLead = hasEndHead
    ? Math.min(pathLen * 0.14, Math.max(width * 2.4, 5), 12)
    : 0
  const waveLen = Math.max(pathLen - headLead, 1)
  const cycles = Math.max(1, Math.round(waveLen / wavelength))
  return {
    cycles,
    headReach: len - pathLen,
    at: (t: number) => {
      const along = t * pathLen
      if (along >= waveLen) {
        // Straight along the chord into the arrowhead.
        return [x1 + ux * along, y1 + uy * along]
      }
      const wt = along / waveLen
      const wave = Math.sin(wt * cycles * 2 * Math.PI) * amp
      return [x1 + ux * along + nx * wave, y1 + uy * along + ny * wave]
    },
  }
}

/** Point at `progress` on the complete rendered arrow centreline, in pixels. */
export function arrowPathPointPx(
  arrow: ArrowStroke,
  dims: VideoOverlayDimensions,
  progress: number
): [number, number] | null {
  const t = Math.min(Math.max(progress, 0), 1)
  const x1 = arrow.start[0] * dims.width
  const y1 = arrow.start[1] * dims.height
  const x2 = arrow.end[0] * dims.width
  const y2 = arrow.end[1] * dims.height
  const len = Math.hypot(x2 - x1, y2 - y1)
  if (len < 1) return null
  const look = resolveArrowLook(arrow)
  if (look.wavy) {
    const width = wavyWidth(arrow.width)
    const headLen = wavyHeadLen(width, len)
    return makeWavyShaft(
      x1,
      y1,
      x2,
      y2,
      width,
      headLen,
      look.head !== 'none'
    ).at(t)
  }
  if (look.mid) {
    const mt = 1 - t
    const cx = look.mid[0] * dims.width
    const cy = look.mid[1] * dims.height
    return [
      mt * mt * x1 + 2 * mt * t * cx + t * t * x2,
      mt * mt * y1 + 2 * mt * t * cy + t * t * y2,
    ]
  }
  return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]
}

/**
 * Effect-shape drawer entry point.  Internally interpolates `keyframes`
 * (if any) at `dctx.currentMs` so callers don't have to know about the
 * keyframe vocabulary. A curve control point rides along with the
 * animated midpoint so the bend keeps its shape while the arrow moves.
 */
export const drawArrow: EffectDrawer<ArrowEffect> = (ctx, effect, dctx) => {
  const { start, end, mid } = arrowPoseAt(effect, dctx.currentMs)
  const reveal = dctx.reveal ?? 1
  strokeArrow(
    ctx,
    {
      start,
      end,
      color: effect.color,
      width: effect.width,
      style: effect.style,
      head: effect.head,
      dashed: effect.dashed,
      wavy: effect.wavy,
      mid,
    },
    dctx.dims,
    reveal
  )

  // Shine: a luminous trail that travels during playback, paused editing and
  // deterministic burn-in export. The panel supplies the appropriate clock;
  // the paused rAF keeps redrawing when the underlying video is static.
  if (effect.shine && reveal >= 1) {
    const { dims } = dctx
    const t = shinePhase(dctx.animationMs ?? performance.now())
    const x1 = start[0] * dims.width
    const y1 = start[1] * dims.height
    const x2 = end[0] * dims.width
    const y2 = end[1] * dims.height
    const look = resolveArrowLook({
      start,
      end,
      style: effect.style,
      head: effect.head,
      dashed: effect.dashed,
      wavy: effect.wavy,
      mid: mid ?? undefined,
    })
    const len = Math.hypot(x2 - x1, y2 - y1)
    // The glow tracks the actual stroked width, which is scaled down for the
    // dribble shape (see wavyWidth) — so a thinner line gets a smaller shine.
    const shineWidth = look.wavy ? wavyWidth(effect.width) : effect.width
    let at: (progress: number) => readonly [number, number]
    if (look.wavy && len >= 1) {
      // Dribble: the shine rides the sine-wave shaft (curving forward around
      // the ripple), sharing the exact sampler the shaft is stroked with.
      const headLen = wavyHeadLen(shineWidth, len)
      const shaft = makeWavyShaft(
        x1,
        y1,
        x2,
        y2,
        shineWidth,
        headLen,
        look.head !== 'none'
      )
      at = shaft.at
    } else if (look.mid) {
      const cx = look.mid[0] * dims.width
      const cy = look.mid[1] * dims.height
      at = progress => {
        const mt = 1 - progress
        return [
          mt * mt * x1 + 2 * mt * progress * cx + progress * progress * x2,
          mt * mt * y1 + 2 * mt * progress * cy + progress * progress * y2,
        ]
      }
    } else {
      at = progress => [x1 + (x2 - x1) * progress, y1 + (y2 - y1) * progress]
    }
    drawShineTrail(ctx, at, t, effect.shine, shineWidth, dims)
  }

  // Optional calibrated distance label. Draw last so its dark pill and white
  // text stay legible above the arrow's own moving shine.
  if (effect.showDistance && reveal >= 1) {
    const meters = fieldMeterDistance(
      start,
      end,
      dctx.calibration,
      sourceDims(dctx)
    )
    const anchor = arrowPathPointPx(
      {
        start,
        end,
        color: effect.color,
        width: effect.width,
        style: effect.style,
        head: effect.head,
        dashed: effect.dashed,
        wavy: effect.wavy,
        mid,
      },
      dctx.dims,
      0.5
    )
    if (meters != null && anchor) {
      paintAboveOccluders(ctx, dctx, () =>
        drawDistanceLabel(
          ctx,
          formatDistanceLabel(meters),
          anchor,
          dctx.dims,
          dctx.animationMs ?? performance.now()
        )
      )
    }
  }
}

/**
 * Stroke the current path as a broadcast-style layered shaft: dark keyline for
 * separation from the pitch, saturated colour, then a narrow specular core.
 */
function strokePolishedPath(
  ctx: CanvasRenderingContext2D,
  width: number,
  foreground: string | CanvasGradient,
  dims: VideoOverlayDimensions
): void {
  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  // 1. Soft cast shadow on the pitch — offset down + blurred so the arrow reads
  //    as sitting just above the grass rather than pasted flat (贴合 / 自然).
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.28)'
  ctx.lineWidth = width
  setShadow(ctx, dims, {
    color: 'rgba(0, 0, 0, 0.4)',
    blur: Math.max(3, width * 0.9),
    offsetX: Math.max(0.5, width * 0.1),
    offsetY: Math.max(2, width * 0.4),
  })
  ctx.stroke()
  clearShadow(ctx)

  // 2. Base colour (no dark rim — the arrows read as clean solid strokes).
  //    No white body-light or specular core: the shaft stays a flat gradient
  //    ribbon to match the lob (drawArc3d), whose centre doesn't read whitish.
  ctx.strokeStyle = foreground
  ctx.lineWidth = width
  ctx.stroke()
  ctx.restore()
}

/**
 * Lower-level stroke used by previews and by `drawArrow`.  Lives at
 * the same level as the effect drawer so call sites that don't have a
 * full effect (live drag preview, burn-in export overrides) can still
 * share the same rendering pipeline.
 */
export function strokeArrow(
  ctx: CanvasRenderingContext2D,
  arrow: ArrowStroke,
  dims: VideoOverlayDimensions,
  reveal = 1
): void {
  const x1 = arrow.start[0] * dims.width
  const y1 = arrow.start[1] * dims.height
  const x2 = arrow.end[0] * dims.width
  const y2 = arrow.end[1] * dims.height

  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.hypot(dx, dy)
  if (len < 1) return

  const look = resolveArrowLook(arrow)
  const headLen = arrowHeadLen(arrow.width, len)

  // Progressive draw-in: shorten the shaft to `reveal` of its length so the
  // arrow grows from tail toward its tip, the head leading the growing point.
  // Re-derive a *shorter* arrow and stroke it fully (reveal = 1) so dashing,
  // head, and gradient stay consistent — for straight/curved shapes the tip
  // rides the same path, so no shape pops in at the end. Wavy is truncated in
  // place (below) since its ripple can't be recreated from endpoints alone.
  if (reveal < 1 && !look.wavy) {
    const p = Math.max(reveal, 0)
    const end2 = look.mid
      ? quadPointNorm(arrow.start, look.mid, arrow.end, p)
      : lerpNorm(arrow.start, arrow.end, p)
    const mid2 = look.mid ? lerpNorm(arrow.start, look.mid, p) : undefined
    strokeArrow(
      ctx,
      {
        start: arrow.start,
        end: end2,
        color: arrow.color,
        width: arrow.width,
        head: look.head,
        dashed: look.dashed,
        mid: mid2,
      },
      dims
    )
    return
  }

  // Streamline "speed" look: the shaft is solid but eases slightly from tail to
  // head so the arrow still reads as motion toward its point. The floor stays
  // high (0.75) — a near-transparent tail made the whole arrow look see-through.
  const solidCol = withAlpha(arrow.color, 1)
  const grad = ctx.createLinearGradient(x1, y1, x2, y2)
  grad.addColorStop(0, withAlpha(arrow.color, 0.75))
  grad.addColorStop(0.4, withAlpha(arrow.color, 0.9))
  grad.addColorStop(1, solidCol)

  const angle = Math.atan2(dy, dx)
  const hasEndHead = look.head !== 'none'
  const hasStartHead = look.head === 'double'

  ctx.save()
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'

  if (look.wavy) {
    // Dribble shaft: a sine wave along the chord, ending on the baseline so
    // the arrowhead reads cleanly. Strokes a touch thinner than the nominal
    // width (and a matching smaller head). The shine (drawArrow) rides the same
    // sampler so the marker curves along this ripple.
    const wWidth = wavyWidth(arrow.width)
    const wHeadLen = wavyHeadLen(wWidth, len)
    const shaft = makeWavyShaft(x1, y1, x2, y2, wWidth, wHeadLen, hasEndHead)
    // Reveal in place: walk the same ripple but stop at `reveal`, keeping the
    // sample density roughly constant so the growing wave stays smooth.
    const p = Math.min(Math.max(reveal, 0), 1)
    const steps = Math.max(2, Math.round(shaft.cycles * 18 * p))
    if (look.dashed) ctx.setLineDash([wWidth * 2, wWidth * 1.6])
    ctx.beginPath()
    for (let i = 0; i <= steps; i++) {
      const [bx, by] = shaft.at((i / steps) * p)
      if (i === 0) ctx.moveTo(bx, by)
      else ctx.lineTo(bx, by)
    }
    strokePolishedPath(ctx, wWidth, grad, dims)
    ctx.setLineDash([])
    if (hasEndHead) {
      // Dribble uses a clean flat (triangular) head — the straight lead-out of
      // the shaft runs into its flat base ("引出的直线连着箭头"). While the
      // wave grows, the head keeps the lead over the shaft it has when
      // finished, so it glides onto the end point, and it points along the
      // chord rather than the local ripple tangent, so it doesn't wobble.
      const tipLen = wavyHeadLen(wWidth, len * p)
      const reach = shaft.headReach * (tipLen / wHeadLen)
      const [sx, sy] = shaft.at(p)
      drawFlatArrowHead(
        ctx,
        sx + Math.cos(angle) * reach,
        sy + Math.sin(angle) * reach,
        angle,
        tipLen,
        solidCol,
        wWidth,
        dims
      )
    }
  } else {
    // Every straight/curved arrow strokes at a constant width (no taper), so
    // the shaft reads as one uniform line. The colour still fades from tail to
    // head for the streamline "speed" look; only the thickness is constant.
    const cx = look.mid ? look.mid[0] * dims.width : 0
    const cy = look.mid ? look.mid[1] * dims.height : 0
    const endAngle = look.mid ? Math.atan2(y2 - cy, x2 - cx) : angle
    const startAngle = look.mid ? Math.atan2(y1 - cy, x1 - cx) : angle + Math.PI
    const shaftBack = headLen * 0.55
    const ex = hasEndHead ? x2 - Math.cos(endAngle) * shaftBack : x2
    const ey = hasEndHead ? y2 - Math.sin(endAngle) * shaftBack : y2
    const sx = hasStartHead ? x1 - Math.cos(startAngle) * shaftBack : x1
    const sy = hasStartHead ? y1 - Math.sin(startAngle) * shaftBack : y1
    if (look.dashed) {
      ctx.setLineDash([
        Math.max(4, arrow.width * 2),
        Math.max(3, arrow.width * 1.6),
      ])
    }
    ctx.beginPath()
    ctx.moveTo(sx, sy)
    if (look.mid) ctx.quadraticCurveTo(cx, cy, ex, ey)
    else ctx.lineTo(ex, ey)
    strokePolishedPath(ctx, arrow.width, grad, dims)
    ctx.setLineDash([])
    if (hasEndHead)
      drawArrowHead(ctx, x2, y2, endAngle, headLen, solidCol, arrow.width, dims)
    if (hasStartHead)
      drawArrowHead(
        ctx,
        x1,
        y1,
        startAngle,
        headLen,
        solidCol,
        arrow.width,
        dims
      )
  }
  ctx.restore()
}

function headShadow(shaftWidth: number): CanvasShadow {
  return {
    color: 'rgba(0, 0, 0, 0.45)',
    blur: Math.max(2, shaftWidth * 0.5),
    offsetY: Math.max(1, shaftWidth * 0.14),
  }
}

/**
 * Flat (triangular) arrowhead: tip → two base corners, with a straight base
 * perpendicular to the chord. Used by the dribble shaft, whose straight
 * lead-out runs cleanly into the flat base.
 */
function drawFlatArrowHead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  headLen: number,
  fillStyle: string | CanvasGradient,
  shaftWidth: number,
  dims: VideoOverlayDimensions
) {
  const bx = x - headLen * Math.cos(angle)
  const by = y - headLen * Math.sin(angle)
  const nx = -Math.sin(angle)
  const ny = Math.cos(angle)
  const half = headLen * 0.5

  ctx.save()
  ctx.lineJoin = 'round'
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(bx + nx * half, by + ny * half)
  ctx.lineTo(bx - nx * half, by - ny * half)
  ctx.closePath()
  // Soft ground shadow lifts the head off the pitch, matching the shaft.
  setShadow(ctx, dims, headShadow(shaftWidth))
  ctx.fillStyle = fillStyle
  ctx.fill()
  ctx.restore()
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  headLen: number,
  fillStyle: string | CanvasGradient,
  shaftWidth: number,
  dims: VideoOverlayDimensions
) {
  // Swept-back barbed head: tip → left barb → concave notch → right barb.
  const lx = x - headLen * Math.cos(angle - ARROW_HEAD_ANGLE)
  const ly = y - headLen * Math.sin(angle - ARROW_HEAD_ANGLE)
  const rx = x - headLen * Math.cos(angle + ARROW_HEAD_ANGLE)
  const ry = y - headLen * Math.sin(angle + ARROW_HEAD_ANGLE)
  const nx = x - headLen * ARROW_HEAD_NOTCH * Math.cos(angle)
  const ny = y - headLen * ARROW_HEAD_NOTCH * Math.sin(angle)

  ctx.save()
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(lx, ly)
  ctx.lineTo(nx, ny)
  ctx.lineTo(rx, ry)
  ctx.closePath()
  // Soft ground shadow lifts the head off the pitch.
  setShadow(ctx, dims, headShadow(shaftWidth))
  ctx.fillStyle = fillStyle
  ctx.fill()
  clearShadow(ctx)

  // Specular highlight along the upper leading edge (tip → left barb).
  ctx.globalCompositeOperation = 'screen'
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)'
  ctx.lineWidth = Math.max(0.6, shaftWidth * 0.16)
  ctx.beginPath()
  ctx.moveTo(x, y)
  ctx.lineTo(lx, ly)
  ctx.stroke()
  ctx.restore()
}

/**
 * Where an arrow is at `currentMs`: its keyframes interpolated, with the curve
 * control point carried along with the moving midpoint so the bend keeps its
 * shape. Shared by the drawer and the hit-test.
 */
export function arrowPoseAt(
  effect: ArrowEffect,
  currentMs: number
): Pick<ArrowEffect, 'start' | 'end' | 'mid'> {
  const { start, end } = interpolateArrowAt(effect, currentMs)
  let mid = effect.mid
  if (mid && (start !== effect.start || end !== effect.end)) {
    const dx = (start[0] + end[0]) / 2 - (effect.start[0] + effect.end[0]) / 2
    const dy = (start[1] + end[1]) / 2 - (effect.start[1] + effect.end[1]) / 2
    mid = [mid[0] + dx, mid[1] + dy]
  }
  return { start, end, mid }
}
