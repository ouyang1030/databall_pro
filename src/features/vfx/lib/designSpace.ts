import type { VideoOverlayDimensions } from '../components/VideoOverlay'

/**
 * The frame every stroke width, font size and margin of an effect is designed
 * on. A maximised Telestration window on a laptop shows the video at about
 * this size.
 */
const DESIGN_WIDTH = 960
const DESIGN_HEIGHT = 540

export interface DesignSpace {
  /** Canvas pixels per design unit — what the context is scaled by. */
  scale: number
  /** The canvas measured in design units, with `dpr` as backing-store pixels
   *  per design unit. */
  dims: VideoOverlayDimensions
}

/**
 * The space effects are drawn in, whatever canvas they land on.
 *
 * Positions are stored as fractions of the frame, but widths and font sizes
 * are plain numbers. Drawn as canvas pixels, a 24 px label was 6% of the frame
 * height in the editor, 3% in a 1080p export and 1.5% in a 4K one. The draw
 * loop scales the context by `scale` and hands the drawers `dims`, so the
 * preview at any window size and the export at any resolution show the same
 * picture.
 */
export function designSpace(canvas: VideoOverlayDimensions): DesignSpace {
  const scale = Math.min(
    canvas.width / DESIGN_WIDTH,
    canvas.height / DESIGN_HEIGHT
  )
  if (!Number.isFinite(scale) || scale <= 0) return { scale: 1, dims: canvas }
  return {
    scale,
    dims: {
      width: canvas.width / scale,
      height: canvas.height / scale,
      dpr: canvas.dpr * scale,
    },
  }
}
