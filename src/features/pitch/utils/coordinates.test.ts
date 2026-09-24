import { describe, it, expect } from 'vitest'
import {
  getPitchDimensions,
  PITCH_ASPECT_RATIO,
  PITCH_LENGTH_WITH_PADDING,
  PITCH_WIDTH_WITH_PADDING,
} from './coordinates'

const ratioOf = ({ width, height }: { width: number; height: number }) =>
  width / height

describe('getPitchDimensions', () => {
  it('keeps the pitch aspect ratio whichever way the container is shaped', () => {
    for (const [w, h] of [
      [1600, 400],
      [400, 1600],
      [1000, 673],
      [1, 1],
    ]) {
      expect(ratioOf(getPitchDimensions(w as number, h as number))).toBeCloseTo(
        PITCH_ASPECT_RATIO,
        10
      )
    }
  })

  it('fits to height when the container is wider than the pitch', () => {
    const { width, height } = getPitchDimensions(2000, 500)
    expect(height).toBe(500)
    expect(width).toBeCloseTo(500 * PITCH_ASPECT_RATIO, 10)
    expect(width).toBeLessThanOrEqual(2000)
  })

  it('fits to width when the container is taller than the pitch', () => {
    const { width, height } = getPitchDimensions(600, 2000)
    expect(width).toBe(600)
    expect(height).toBeCloseTo(600 / PITCH_ASPECT_RATIO, 10)
    expect(height).toBeLessThanOrEqual(2000)
  })

  it('returns the container itself when it already matches the ratio', () => {
    const height = 500
    const width = height * PITCH_ASPECT_RATIO
    expect(getPitchDimensions(width, height)).toEqual({ width, height })
  })

  it('never overflows the container on either axis', () => {
    for (const [w, h] of [
      [300, 200],
      [200, 300],
      [1920, 1080],
      [1080, 1920],
    ]) {
      const fitted = getPitchDimensions(w as number, h as number)
      expect(fitted.width).toBeLessThanOrEqual((w as number) + 1e-9)
      expect(fitted.height).toBeLessThanOrEqual((h as number) + 1e-9)
    }
  })
})

describe('pitch constants', () => {
  it('pads both axes by the same margin', () => {
    expect(PITCH_LENGTH_WITH_PADDING).toBe(113)
    expect(PITCH_WIDTH_WITH_PADDING).toBe(76)
    expect(PITCH_ASPECT_RATIO).toBeCloseTo(113 / 76, 10)
  })
})
