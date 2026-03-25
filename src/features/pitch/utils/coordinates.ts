/**
 * Pitch coordinate utilities
 *
 * Tracking data matches standard pitch metric coordinates:
 * Center (0,0), X: -52.5 to 52.5, Y: -34 to 34 (Top-Left is -52.5, 34)
 * This utility transforms these to canvas pixel coordinates.
 */

// Standard pitch dimensions in meters
export const PITCH_LENGTH = 105
export const PITCH_WIDTH = 68

// Aspect ratio for rendering
export const PITCH_ASPECT_RATIO = PITCH_LENGTH / PITCH_WIDTH // ~1.54

/**
 * Transform metric coordinates to canvas pixels
 * System: Center (0,0), X: -52.5..52.5, Y: -34..34
 * Canvas: Top-Left (0,0)
 */
export function toCanvasCoords(
  metricX: number,
  metricY: number,
  canvasWidth: number,
  canvasHeight: number
): { x: number; y: number } {
  // Normalize X: -52.5 -> 0, 52.5 -> 1
  const normX = (metricX + PITCH_LENGTH / 2) / PITCH_LENGTH

  // Normalize Y: 34 -> 0, -34 -> 1 (Inverted Y axis for canvas)
  const normY = (PITCH_WIDTH / 2 - metricY) / PITCH_WIDTH

  return {
    x: normX * canvasWidth,
    y: normY * canvasHeight,
  }
}

/**
 * Calculate canvas dimensions that maintain pitch aspect ratio
 */
export function getPitchDimensions(
  containerWidth: number,
  containerHeight: number
): { width: number; height: number } {
  const containerRatio = containerWidth / containerHeight

  if (containerRatio > PITCH_ASPECT_RATIO) {
    // Container is wider than pitch, fit to height
    const height = containerHeight
    const width = height * PITCH_ASPECT_RATIO
    return { width, height }
  } else {
    // Container is taller than pitch, fit to width
    const width = containerWidth
    const height = width / PITCH_ASPECT_RATIO
    return { width, height }
  }
}
