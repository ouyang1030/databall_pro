import { describe, expect, it } from 'vitest'

import { MATTE_MARGIN, occluderAlpha } from './occluderMatte'

type Colour = readonly [number, number, number]

const GRASS: Colour = [78, 118, 46]
const DARK_GRASS: Colour = [64, 98, 38]
const RED: Colour = [190, 40, 50]
const BLACK: Colour = [30, 34, 32]
const WHITE: Colour = [225, 232, 220]

// A crop of 38 × 55 pixels around a box of 20 × 40.
const WIDTH = 38
const HEIGHT = 55
const BOX = {
  x: Math.round(20 * MATTE_MARGIN.side),
  y: Math.round(40 * MATTE_MARGIN.top),
  width: 20,
  height: 40,
}

/** Paint a crop, first rule that applies wins. Positions are in the box. */
function crop(
  paint: (x: number, y: number) => Colour | null,
  ground: (x: number, y: number) => Colour = () => GRASS
): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(WIDTH * HEIGHT * 4)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const at = [x - BOX.x, y - BOX.y] as const
      pixels.set([...(paint(...at) ?? ground(...at)), 255], (y * WIDTH + x) * 4)
    }
  }
  return pixels
}

/** Torso and two legs, a gap of grass between them. */
function figure(kit: Colour) {
  return (x: number, y: number): Colour | null => {
    if (y >= 2 && y < 24 && x >= 5 && x < 15) return kit
    if (y >= 24 && y < 42 && (x === 5 || x === 6 || x === 7)) return kit
    if (y >= 24 && y < 42 && (x === 12 || x === 13 || x === 14)) return kit
    return null
  }
}

function matte(pixels: Uint8ClampedArray, isBall = false) {
  const alpha = occluderAlpha(pixels, WIDTH, HEIGHT, isBall)
  return (x: number, y: number) => alpha[(y + BOX.y) * WIDTH + x + BOX.x] ?? 0
}

describe('occluderAlpha', () => {
  it('finds the body and leaves the grass around it', () => {
    const at = matte(crop(figure(RED)))
    expect(at(10, 12)).toBe(1)
    // Below the box, where the detector tends to cut off the feet.
    expect(at(6, 41)).toBeGreaterThan(0.8)
    // Between the legs and in the corners of the box: grass.
    expect(at(10, 34)).toBeLessThan(0.05)
    expect(at(1, 4)).toBeLessThan(0.05)
    expect(at(18, 36)).toBeLessThan(0.05)
  })

  it('finds a black kit but not a shadow on the grass', () => {
    const shadow: Colour = [47, 71, 28]
    const at = matte(
      crop(figure(BLACK), (x, y) => (y > 34 && x > 14 ? shadow : GRASS))
    )
    expect(at(10, 12)).toBeGreaterThan(0.9)
    expect(at(18, 38)).toBeLessThan(0.05)
  })

  it('takes mowing stripes for grass', () => {
    const at = matte(crop(figure(RED), x => (x < 10 ? GRASS : DARK_GRASS)))
    expect(at(2, 10)).toBeLessThan(0.05)
    expect(at(18, 10)).toBeLessThan(0.05)
  })

  it('leaves a pitch line beside the player painted over', () => {
    const line = (_x: number, y: number): Colour | null =>
      y >= 28 && y < 31 ? WHITE : null
    const at = matte(crop((x, y) => figure(RED)(x, y) ?? line(x, y)))
    expect(at(-5, 29)).toBeLessThan(0.05)
    expect(at(24, 29)).toBeLessThan(0.05)
  })

  it('keeps a white boot joined to the leg by a sock like the grass', () => {
    const kit = figure(WHITE)
    const at = matte(crop((x, y) => (y >= 30 && y < 36 ? null : kit(x, y))))
    expect(at(6, 33)).toBeGreaterThan(0.9)
    expect(at(10, 33)).toBeLessThan(0.05)
  })

  it('falls back to an ellipse for a kit like the grass', () => {
    const at = matte(crop(figure([80, 122, 48])))
    expect(at(10, 20)).toBe(1)
    expect(at(1, 1)).toBe(0)
    // The ellipse has no legs: between them it is as solid as on them.
    expect(at(10, 30)).toBe(1)
  })

  it('falls back to an ellipse where there is no grass to compare with', () => {
    const at = matte(crop(figure(RED), () => [120, 118, 125]))
    expect(at(10, 20)).toBe(1)
    expect(at(1, 1)).toBe(0)
  })

  it('changes gradually between outline and ellipse', () => {
    // One row more or less of a visible shirt must not flip the shape.
    const between = Array.from({ length: 20 }, (_, rows) =>
      matte(crop((x, y) => (y < 4 + rows ? figure(RED)(x, y) : null)))(16, 20)
    )
    expect(between[0]).toBeGreaterThan(0.9)
    expect(between.at(-1)).toBeLessThan(0.05)
    const steps = between.slice(1).map((value, i) => between[i]! - value)
    expect(Math.max(...steps)).toBeLessThan(0.4)
  })

  it('finds a ball, and nothing where there is none', () => {
    const ball = (x: number, y: number): Colour | null =>
      Math.hypot((x - 10) / 9, (y - 20) / 18) < 1 ? WHITE : null
    expect(matte(crop(ball), true)(10, 20)).toBe(1)
    const nothing = occluderAlpha(
      crop(() => null),
      WIDTH,
      HEIGHT,
      true
    )
    expect(Math.max(...nothing)).toBe(0)
  })
})
