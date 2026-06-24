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
export const PADDING_METERS = 4 // meters of margin/padding around the pitch lines

// Dimensions including margins
export const PITCH_LENGTH_WITH_PADDING = PITCH_LENGTH + 2 * PADDING_METERS // 113
export const PITCH_WIDTH_WITH_PADDING = PITCH_WIDTH + 2 * PADDING_METERS // 76

// Aspect ratio for rendering
export const PITCH_ASPECT_RATIO =
  PITCH_LENGTH_WITH_PADDING / PITCH_WIDTH_WITH_PADDING // ~1.4868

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
