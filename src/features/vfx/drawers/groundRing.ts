import { colorWithAlpha, withAlpha } from '../lib/hexColor'
import {
  groundCircleExtent,
  normToFieldM,
  type Homography,
} from '../lib/projection'
import type { Vec2Norm } from '../types'
import { sourceDims, type DrawContext } from './types'

/** A circle on the pitch as the camera sees it. */
export interface GroundRing {
  /** Half-width and half-height on screen. */
  rx: number
  ry: number
  /** Its radius seen from straight above. Stroke widths and whatever rises
   *  from the ring are measured by it: they do not flatten with the ground. */
  size: number
}

/** Height to width without a calibration, for a camera on a main stand. */
const UNCALIBRATED_FLATNESS = 0.49

/** Flattest ring drawn. From a very low camera it would close up to a line. */
const MIN_FLATNESS = 0.2

/** Bounds as shares of the frame's shorter side. Near a degenerate homography
 *  or the horizon a ring would cover the frame or shrink below a pixel. */
const MIN_SIZE = 0.0075
const MAX_HALF_WIDTH = 0.25
/** Smallest ring without a calibration. */
const MIN_UNCALIBRATED_SIZE = 0.026

/** A ring of a fixed size on screen, for a clip without a calibration. */
export function uncalibratedRing(rx: number): GroundRing {
  return { rx, ry: rx * UNCALIBRATED_FLATNESS, size: rx }
}

/**
 * The ring of `radiusM` pitch metres around the normalized `center`, seen
 * through the clip's calibration: big near the camera, small and flat far away.
 * Without one it is a fixed share of the frame that still scales with `radiusM`.
 *
 * A single scale for both directions, as it was before, drew the rings a third
 * too narrow: from a stand, a metre across the picture is much longer than a
 * metre into it.
 */
export function groundRing(
  center: Vec2Norm,
  radiusM: number,
  dctx: Pick<DrawContext, 'dims' | 'calibration' | 'source' | 'video'>
): GroundRing {
  const { dims, calibration } = dctx
  const src = sourceDims(dctx)
  const side = Math.min(dims.width, dims.height)
  if (calibration && src) {
    const at = normToFieldM(center, calibration.homography as Homography, src)
    const extent =
      at &&
      groundCircleExtent(
        at,
        radiusM,
        calibration.inverseHomography as Homography,
        src,
        dims
      )
    if (extent) {
      const [rx] = extent
      const ry = Math.max(extent[1], rx * MIN_FLATNESS)
      const size = Math.sqrt(rx * ry)
      if (Number.isFinite(size) && size > 0) {
        const fit = Math.min(
          Math.max(1, (side * MIN_SIZE) / size),
          (side * MAX_HALF_WIDTH) / rx
        )
        return { rx: rx * fit, ry: ry * fit, size: size * fit }
      }
    }
  }
  const rx = Math.max(side * 0.03 * radiusM, side * MIN_UNCALIBRATED_SIZE)
  return uncalibratedRing(Math.min(rx, side * MAX_HALF_WIDTH))
}

/** Paint a translucent-filled, crisp-stroked ring around the pixel centre
 *  (`cx`,`cy`). */
export function strokeGroundRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  { rx, ry, size }: GroundRing,
  color: string
): void {
  ctx.save()
  ctx.beginPath()
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2)
  ctx.fillStyle = colorWithAlpha(color, 0.22)
  ctx.fill()
  ctx.lineWidth = Math.max(2, size * 0.06)
  ctx.strokeStyle = withAlpha(color, 1)
  ctx.stroke()
  ctx.restore()
}
