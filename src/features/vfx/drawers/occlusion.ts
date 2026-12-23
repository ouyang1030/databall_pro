import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { MATTE_MARGIN, occluderAlpha } from '../lib/occluderMatte'
import {
  cellOrigin,
  cellPixels,
  cropSheet,
  readVideoCrops,
  type CropSheet,
  type VideoCrop,
} from '../lib/videoCrops'
import type { Detection } from '../types'
import type { DrawSourceFrame } from './types'

/**
 * Occlusion pass: erase the canvas (via `destination-out`) where people and
 * the ball are, so the video beneath shows through and they appear IN FRONT
 * of any ground effect drawn under them. Because the overlay canvas sits over
 * the `<video>`, erasing a region reveals the real player pixels — no
 * re-compositing needed. Called after the ground effects and before the
 * floating annotations, so only the on-grass effects are occluded.
 *
 * They are erased along their outline in the picture (`lib/occluderMatte.ts`).
 * Without a readable picture an ellipse in the detection box stands in: it
 * leaves grass beside the body unpainted and paints over feet and arms.
 */
export function punchOutOccluders(
  ctx: CanvasRenderingContext2D,
  detections: readonly Detection[],
  dims: VideoOverlayDimensions,
  picture?: DrawSourceFrame | null
): void {
  if (detections.length === 0) return
  const outlines = picture ? readOutlines(picture, detections) : null

  ctx.save()
  ctx.globalCompositeOperation = 'destination-out'
  if (outlines) {
    const { sheet, crops, canvas } = outlines
    crops.forEach((crop, index) => {
      const [x, y] = cellOrigin(sheet, index)
      ctx.drawImage(
        canvas,
        x,
        y,
        sheet.cellWidth,
        sheet.cellHeight,
        crop.x * dims.width,
        crop.y * dims.height,
        crop.width * dims.width,
        crop.height * dims.height
      )
    })
  } else {
    for (const detection of detections) eraseEllipse(ctx, detection, dims)
  }
  ctx.restore()
}

function eraseEllipse(
  ctx: CanvasRenderingContext2D,
  { bbox: [bx, by, bw, bh], cls }: Detection,
  dims: VideoOverlayDimensions
): void {
  const isBall = cls === 'ball'
  // The ball is small — cover it a touch beyond its box; players hug the box
  // a bit tighter horizontally (the box corners are usually grass).
  const rx = (bw / 2) * dims.width * (isBall ? 1.35 : 0.92)
  const ry = (bh / 2) * dims.height * (isBall ? 1.35 : 1.0)
  if (rx <= 0.5 || ry <= 0.5) return

  ctx.save()
  ctx.translate((bx + bw / 2) * dims.width, (by + bh / 2) * dims.height)
  ctx.scale(rx, ry)
  // Unit circle in the scaled space → an ellipse; feathered so the erase is
  // full in the body core and softens at the silhouette edge.
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1)
  grad.addColorStop(0, 'rgba(0, 0, 0, 1)')
  grad.addColorStop(0.72, 'rgba(0, 0, 0, 1)')
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
  ctx.fillStyle = grad
  ctx.beginPath()
  ctx.arc(0, 0, 1, 0, Math.PI * 2)
  ctx.fill()
  ctx.restore()
}

/** Outlines as opacity: one cell of `canvas` for each crop of the picture. */
interface Outlines {
  sheet: CropSheet
  crops: VideoCrop[]
  canvas: HTMLCanvasElement
}

let outlineCanvas: HTMLCanvasElement | null = null
/** The last outlines read. A paused frame is redrawn for as long as a Shine
 *  runs on it, with the same picture and the same boxes every time. */
let latest: (Outlines & { image: CanvasImageSource; key: string }) | null = null

function readOutlines(
  picture: DrawSourceFrame,
  detections: readonly Detection[]
): Outlines | null {
  const { image } = picture
  const boxes = detections.map(({ bbox }) => bbox.join())
  const key = [picture.id, ...boxes].join(';')
  if (latest?.image === image && latest.key === key) return latest
  latest = null

  const crops = detections.map(({ bbox: [x, y, width, height] }) => ({
    x: x - width * MATTE_MARGIN.side,
    y: y - height * MATTE_MARGIN.top,
    width: width * (1 + 2 * MATTE_MARGIN.side),
    height: height * (1 + MATTE_MARGIN.top + MATTE_MARGIN.bottom),
  }))
  const sheet = cropSheet(crops, picture)
  const pixels = readVideoCrops(image, crops, sheet)
  outlineCanvas ??= document.createElement('canvas')
  const canvas = outlineCanvas
  const ctx = canvas.getContext('2d')
  if (!pixels || !ctx) return null
  if (canvas.width < sheet.width) canvas.width = sheet.width
  if (canvas.height < sheet.height) canvas.height = sheet.height

  const { cellWidth, cellHeight } = sheet
  const opacity = ctx.createImageData(sheet.width, sheet.height)
  detections.forEach(({ cls }, index) => {
    const [left, top] = cellOrigin(sheet, index)
    const cell = cellPixels(pixels, sheet, index)
    const outline = occluderAlpha(cell, cellWidth, cellHeight, cls === 'ball')
    outline.forEach((value, pixel) => {
      const x = left + (pixel % cellWidth)
      const y = top + Math.floor(pixel / cellWidth)
      opacity.data[(y * sheet.width + x) * 4 + 3] = value * 255
    })
  })
  ctx.putImageData(opacity, 0, 0)
  latest = { sheet, crops, canvas, image, key }
  return latest
}
