import { describe, expect, it } from 'vitest'

import { cellOrigin, cellPixels, cropSheet } from './videoCrops'

const crop = (height: number) => ({ x: 0.1, y: 0.1, width: 0.03, height })
const frame = { width: 1920, height: 1080 }

describe('cropSheet', () => {
  it('makes cells about as fine as the video for a few players', () => {
    const sheet = cropSheet([crop(0.1), crop(0.05)], frame)
    expect(sheet.cellHeight).toBeGreaterThanOrEqual(108)
    expect(sheet.cellHeight).toBeLessThanOrEqual(150)
  })

  it.each([1, 7, 23, 60])('keeps %i crops within what can be read', count => {
    const crops = Array.from({ length: count }, () => crop(0.4))
    const sheet = cropSheet(crops, frame)
    expect(sheet.cellWidth * sheet.cellHeight * count).toBeLessThan(90_000)
    expect(sheet.width).toBeLessThanOrEqual(1024)
    for (let i = 0; i < count; i++) {
      const [x, y] = cellOrigin(sheet, i)
      expect(x + sheet.cellWidth).toBeLessThanOrEqual(sheet.width)
      expect(y + sheet.cellHeight).toBeLessThanOrEqual(sheet.height)
    }
  })
})

describe('cellPixels', () => {
  it('copies one cell out of the sheet', () => {
    const sheet = {
      cellWidth: 2,
      cellHeight: 2,
      columns: 2,
      width: 4,
      height: 4,
    }
    // Every pixel says where it is: its number on the sheet in red.
    const pixels = new Uint8Array(4 * 4 * 4)
    for (let i = 0; i < 16; i++) pixels[i * 4] = i
    const red = (index: number) =>
      [...cellPixels(pixels, sheet, index)].filter((_, i) => i % 4 === 0)
    expect(red(0)).toEqual([0, 1, 4, 5])
    expect(red(3)).toEqual([10, 11, 14, 15])
  })
})
