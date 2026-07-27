/**
 * The canonical off-screen raster every pitch export renders into, in CSS
 * pixels. 1356 x 912 is 12x the padded pitch (113 m x 76 m), so it matches
 * `PITCH_ASPECT_RATIO` exactly and nothing is stretched.
 *
 * Both the still-image copy and the animation encoder size their output from
 * these constants rather than from the live stage. The Pitch panel is
 * resizable, so a ratio derived from the stage alone makes the exported pixel
 * count — and therefore the printed size a 300 DPI image promises — move with
 * whatever the user happened to drag the panel to.
 */
export const PITCH_EXPORT_WIDTH = 1356
export const PITCH_EXPORT_HEIGHT = 912

/** Screen DPI the CSS pixel is defined against, i.e. a 1:1 raster. */
export const CSS_DPI = 96

/**
 * Pixel ratio that turns `PITCH_EXPORT_WIDTH` CSS pixels into `targetDpi`.
 * 300 / 96 = 3.125, so a 300 DPI copy is 4238 x 2850 px — 14.1 x 9.5 inches
 * when printed at the DPI the injected `pHYs` chunk declares.
 */
export function getTargetPixelRatio(targetDpi = 300): number {
  return Math.max(1, targetDpi / CSS_DPI)
}

/**
 * Pixel ratio a Konva stage of `stageWidth` logical units needs so that
 * `stage.toCanvas`/`toBlob` produce the canonical raster at `targetDpi`. The
 * default leaves the raster at its own size, which is what the video encoder
 * wants; a still image passes 300 for print resolution.
 *
 * Konva re-rasterizes the whole scene graph at this ratio rather than scaling a
 * bitmap, so a small panel still exports crisp vector output.
 */
export function getStageExportPixelRatio(
  stageWidth: number,
  targetDpi = CSS_DPI
): number {
  if (!Number.isFinite(stageWidth) || stageWidth <= 0) {
    return getTargetPixelRatio(targetDpi)
  }
  return (PITCH_EXPORT_WIDTH * getTargetPixelRatio(targetDpi)) / stageWidth
}

/** Output pixel dimensions of an export at `targetDpi`. */
export function getExportPixelSize(targetDpi = 300): {
  width: number
  height: number
} {
  const ratio = getTargetPixelRatio(targetDpi)
  return {
    width: Math.round(PITCH_EXPORT_WIDTH * ratio),
    height: Math.round(PITCH_EXPORT_HEIGHT * ratio),
  }
}
