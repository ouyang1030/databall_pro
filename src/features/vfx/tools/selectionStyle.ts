/**
 * Shared style constants for the white dashed selection overlay.
 * Lives in `tools/` because every descriptor's `drawSelection`
 * implementation should read from the same palette — drift would
 * read as "this tool's selection is broken" to users.
 */
export const OUTLINE_COLOR = 'rgba(255, 255, 255, 0.95)'
export const VERTEX_COLOR = 'rgba(255, 255, 255, 0.95)'
export const OUTLINE_LINE_WIDTH = 1.5
export const OUTLINE_DASH: readonly [number, number] = [4, 3]

/** Padding around bounding-box outlines so the highlight doesn't kiss
 *  the underlying stroke. */
export const OUTLINE_PAD_PX = 6

/** Radius for endpoint drag handles on arrow / line tools. */
export const HANDLE_RADIUS_PX = 7
