import { describe, expect, it } from 'vitest'
import { getTargetPixelRatio, injectPngDpi } from './pngDpi'

describe('pngDpi utility', () => {
  it('calculates 300 DPI target pixel ratio correctly', () => {
    // 300 / 96 = 3.125
    expect(getTargetPixelRatio(300)).toBe(3.125)
  })

  it('injects pHYs chunk with 300 DPI (11811 ppm) into a mock PNG', () => {
    // Minimal mock PNG: Header + IHDR + IDAT (empty)
    const mockHeader = [137, 80, 78, 71, 13, 10, 26, 10]
    const mockIhdrLen = [0, 0, 0, 13]
    const mockIhdrType = [73, 72, 68, 82] // 'IHDR'
    const mockIhdrData = new Array(13).fill(0)
    const mockIhdrCrc = [0, 0, 0, 0]
    const mockRest = [0, 0, 0, 0, 73, 68, 65, 84, 0, 0, 0, 0] // IDAT

    const mockPng = new Uint8Array([
      ...mockHeader,
      ...mockIhdrLen,
      ...mockIhdrType,
      ...mockIhdrData,
      ...mockIhdrCrc,
      ...mockRest,
    ])

    const result = injectPngDpi(mockPng, 300)
    expect(result.length).toBe(mockPng.length + 21) // pHYs chunk is 21 bytes

    // Check chunk type 'pHYs' at offset 37 (header 8 + len/type 8 + data 13 + crc 4 = 33 len, len 4 + type 4)
    expect(result[33 + 4]).toBe(0x70) // 'p'
    expect(result[33 + 5]).toBe(0x48) // 'H'
    expect(result[33 + 6]).toBe(0x59) // 'Y'
    expect(result[33 + 7]).toBe(0x73) // 's'

    // Read X ppm (11811 = 0x2E23)
    const view = new DataView(result.buffer)
    const xPpm = view.getUint32(33 + 8, false)
    expect(xPpm).toBe(11811)
  })

  it('returns original bytes if not a valid PNG', () => {
    const invalidData = new Uint8Array([1, 2, 3, 4, 5])
    expect(injectPngDpi(invalidData, 300)).toBe(invalidData)
  })

  it('replaces an existing pHYs chunk instead of duplicating it', () => {
    const mockHeader = [137, 80, 78, 71, 13, 10, 26, 10]
    const mockIhdr = [
      0,
      0,
      0,
      13,
      73,
      72,
      68,
      82,
      ...new Array(13).fill(0),
      0,
      0,
      0,
      0,
    ]
    const oldPhys = [
      0,
      0,
      0,
      9,
      112,
      72,
      89,
      115,
      ...new Array(9).fill(0),
      0,
      0,
      0,
      0,
    ]
    const mockIdat = [0, 0, 0, 0, 73, 68, 65, 84, 0, 0, 0, 0]
    const mockPng = new Uint8Array([
      ...mockHeader,
      ...mockIhdr,
      ...oldPhys,
      ...mockIdat,
    ])

    const result = injectPngDpi(mockPng, 300)
    const text = String.fromCharCode(...result)
    expect(text.match(/pHYs/g)).toHaveLength(1)
    expect(result.length).toBe(mockPng.length)
    expect(new DataView(result.buffer).getUint32(41, false)).toBe(11811)
  })
})
