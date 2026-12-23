/**
 * Which pixels around a detection box are the player, and which are grass.
 *
 * Used to put players in front of the effects drawn on the pitch. It compares
 * every pixel with the grass around this player in this frame, so it follows
 * mowing stripes, floodlights and shade without fixed colours. The matte Move
 * Player cuts out with (`keyPitchPixels`) keeps a block of grass around the
 * torso: invisible when pasted back onto grass, a green box on a blue zone.
 */

/** Picture read around a detection box, as a share of the box. Boxes tend to
 *  cut off the feet and a stretched-out arm or leg. */
export const MATTE_MARGIN = { side: 0.45, top: 0.12, bottom: 0.25 } as const

/** Colour distance from the grass at which a pixel starts to count as player,
 *  and at which it does fully. Next to a kit, video compression shifts the
 *  colour of the grass by a little less than the first. */
const DISTANCE_FROM = 0.17
const DISTANCE_TO = 0.34
/** Weights of darker and brighter than the grass in that distance. A dark kit
 *  is little else than dark; a hard shadow at 60% brightness stays grass. */
const DARKER_WEIGHT = 0.4
const BRIGHTER_WEIGHT = 0.4
/** Keeps the colour of nearly black pixels from being noise. */
const DARK_OFFSET = 12
/** How much of the margin is grass to compare with, and how much of the body's
 *  middle was found: up to the first share the outline is worth nothing (the
 *  stands, a crowd; a kit the colour of the grass), from the second everything.
 *  In between it is mixed with the plain ellipse. Players hover around any
 *  single limit, and switching from one shape to the other flickers. */
const GRASS_SHARE = [0.2, 0.45] as const
const BODY_SHARE = [0.2, 0.45] as const
/** Gap up and down the body that is filled, as a share of the box's height: a
 *  dark sock between the shorts and a white boot. */
const FILLED_GAP = 0.25

function smoothstep(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)))
  return t * t * (3 - 2 * t)
}

function median(values: number[]): number {
  return Float32Array.from(values).sort()[values.length >> 1] ?? 0
}

/** The detection box within a crop that has `MATTE_MARGIN` around it. */
function boxInCrop(width: number, height: number) {
  const { side, top, bottom } = MATTE_MARGIN
  const boxWidth = width / (1 + 2 * side)
  const boxHeight = height / (1 + top + bottom)
  return {
    left: side * boxWidth,
    top: top * boxHeight,
    width: boxWidth,
    height: boxHeight,
  }
}

/** The stand-in for an outline: an ellipse in the box with a soft edge. */
function ellipseAt(across: number, down: number): number {
  const distance = Math.hypot((across - 0.5) / 0.46, (down - 0.5) / 0.5)
  return 1 - smoothstep(0.72, 1, distance)
}

/**
 * Opacity (0–1) of the player, or the ball, at every pixel of an RGBA crop that
 * has `MATTE_MARGIN` around the detection box.
 */
export function occluderAlpha(
  pixels: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  isBall: boolean
): Float32Array {
  const count = width * height
  const box = boxInCrop(width, height)
  const right = box.left + box.width
  const bottom = box.top + box.height
  const inBox = (x: number, y: number): [across: number, down: number] => [
    (x + 0.5 - box.left) / box.width,
    (y + 0.5 - box.top) / box.height,
  ]

  const red = new Float32Array(count)
  const blue = new Float32Array(count)
  const light = new Float32Array(count)
  const grass: [red: number[], blue: number[], light: number[]] = [[], [], []]
  let margin = 0
  for (let i = 0; i < count; i++) {
    const r = pixels[i * 4] ?? 0
    const g = pixels[i * 4 + 1] ?? 0
    const b = pixels[i * 4 + 2] ?? 0
    // Colour as ratios to green, so shade changes `light` only.
    const u = (r + DARK_OFFSET) / (g + DARK_OFFSET)
    const v = (b + DARK_OFFSET) / (g + DARK_OFFSET)
    const y = 0.3 * r + 0.6 * g + 0.1 * b
    red[i] = u
    blue[i] = v
    light[i] = y
    const x = i % width
    if (
      x < box.left / 2 ||
      x >= width - box.left / 2 ||
      Math.floor(i / width) >= (bottom + height) / 2
    ) {
      margin++
      if (g > 24 && g > r * 1.03 && g > b * 1.05) {
        grass[0].push(u)
        grass[1].push(v)
        grass[2].push(y)
      }
    }
  }
  const grassRed = median(grass[0])
  const grassBlue = median(grass[1])
  const grassLight = median(grass[2])

  const unlike = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const colour = Math.hypot(
      ((red[i] ?? 0) - grassRed) * 1.3,
      (blue[i] ?? 0) - grassBlue
    )
    const brighter = ((light[i] ?? 0) - grassLight) / (grassLight + 6)
    unlike[i] = smoothstep(
      DISTANCE_FROM,
      DISTANCE_TO,
      colour +
        (brighter > 0 ? BRIGHTER_WEIGHT * brighter : -DARKER_WEIGHT * brighter)
    )
  }
  clearPitchLines(unlike, width, height, (i, x, y) => {
    const outside = x < box.left || x >= right || y < box.top || y >= bottom
    const white = (red[i] ?? 0) < 1.25 && (blue[i] ?? 0) > grassBlue + 0.12
    return outside && white && (light[i] ?? 0) > grassLight * 1.25
  })

  // Averaging with the neighbours drops specks, closes pinholes and leaves a
  // soft edge.
  const solid = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const near = blurredAt(unlike, width, height, i % width, (i / width) | 0)
    solid[i] = smoothstep(0.3, 0.62, near)
  }
  fillGaps(solid, width, height, FILLED_GAP * box.height)

  const alpha = new Float32Array(count)
  let body = 0
  let found = 0
  for (let y = 0; y < height; y++) {
    const above = Math.max(0, box.top - y - 0.5) / box.height
    const below = Math.max(0, y + 0.5 - bottom) / box.height
    const rowWeight =
      (1 - smoothstep(0.04, MATTE_MARGIN.top, above)) *
      (1 - smoothstep(0.12, MATTE_MARGIN.bottom, below))
    for (let x = 0; x < width; x++) {
      const beside =
        Math.max(0, box.left - x - 0.5, x + 0.5 - right) / box.width
      const value =
        (solid[y * width + x] ?? 0) *
        rowWeight *
        (1 - smoothstep(0.18, MATTE_MARGIN.side, beside))
      alpha[y * width + x] = value
      const [across, down] = inBox(x, y)
      if (across > 0.3 && across < 0.7 && down > 0.12 && down < 0.8) {
        body++
        found += value
      }
    }
  }

  const onGrass = smoothstep(...GRASS_SHARE, grass[0].length / margin)
  // The detector also takes white boots and spots on the pitch for the ball.
  // An ellipse there would be a hole in the drawing with nothing in it.
  if (isBall) return alpha.map(value => value * onGrass)
  const trust = onGrass * smoothstep(...BODY_SHARE, found / body)
  if (trust === 1) return alpha
  return alpha.map((value, i) => {
    const ellipse = ellipseAt(...inBox(i % width, Math.floor(i / width)))
    return ellipse + (value - ellipse) * trust
  })
}

/** A painted line runs out of the crop, a boot does not: clear what is
 *  connected to the crop's edge through line-like pixels. */
function clearPitchLines(
  unlike: Float32Array,
  width: number,
  height: number,
  isLine: (index: number, x: number, y: number) => boolean
): void {
  const pending: number[] = []
  const visit = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return
    const i = y * width + x
    if (!unlike[i] || !isLine(i, x, y)) return
    unlike[i] = 0
    pending.push(i)
  }
  for (let x = 0; x < width; x++) {
    visit(x, 0)
    visit(x, height - 1)
  }
  for (let y = 0; y < height; y++) {
    visit(0, y)
    visit(width - 1, y)
  }
  for (let i = pending.pop(); i !== undefined; i = pending.pop()) {
    const x = i % width
    const y = Math.floor(i / width)
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) visit(x + dx, y + dy)
    }
  }
}

/** Fill what lies between two parts of the player in the same column, unless it
 *  is longer than `gap`. */
function fillGaps(
  solid: Float32Array,
  width: number,
  height: number,
  gap: number
): void {
  // The nearest part above and below, fading with distance: half way across a
  // gap of just that length, half of either is left.
  const fade = 1 / gap
  const above = new Float32Array(solid.length)
  for (let i = 0; i < solid.length; i++) {
    const from = i < width ? 0 : (above[i - width] ?? 0) - fade
    above[i] = Math.max(solid[i] ?? 0, from)
  }
  const below = new Float32Array(width)
  for (let i = width * height - 1; i >= 0; i--) {
    const x = i % width
    below[x] = Math.max(solid[i] ?? 0, (below[x] ?? 0) - fade)
    const filled = smoothstep(0.4, 0.6, Math.min(above[i] ?? 0, below[x] ?? 0))
    solid[i] = Math.max(solid[i] ?? 0, filled)
  }
}

/** 3 × 3 average, the centre counting most. */
function blurredAt(
  values: Float32Array,
  width: number,
  height: number,
  x: number,
  y: number
): number {
  let sum = 0
  let weights = 0
  for (let dy = -1; dy <= 1; dy++) {
    const ny = y + dy
    if (ny < 0 || ny >= height) continue
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx
      if (nx < 0 || nx >= width) continue
      const weight = (dx === 0 ? 2 : 1) * (dy === 0 ? 2 : 1)
      sum += (values[ny * width + nx] ?? 0) * weight
      weights += weight
    }
  }
  return sum / weights
}
