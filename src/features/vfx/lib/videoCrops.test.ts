import { afterEach, describe, expect, it, vi } from 'vitest'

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

describe('video crop readback', () => {
  afterEach(() => vi.restoreAllMocks())

  async function setup() {
    vi.resetModules()
    const { readVideoCrops, releaseVideoCropBuffers } =
      await import('./videoCrops')
    const gl = {
      NO_ERROR: 0,
      canvas: { width: 1, height: 1 },
      createProgram: vi.fn().mockReturnValue({}),
      createShader: vi.fn().mockReturnValue({}),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      attachShader: vi.fn(),
      bindAttribLocation: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn().mockReturnValue(true),
      useProgram: vi.fn(),
      bindBuffer: vi.fn(),
      createBuffer: vi.fn(),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      bindTexture: vi.fn(),
      createTexture: vi.fn(),
      texParameteri: vi.fn(),
      texImage2D: vi.fn(),
      viewport: vi.fn(),
      bufferData: vi.fn(),
      drawArrays: vi.fn(),
      readPixels: vi.fn(),
      getError: vi.fn().mockReturnValue(0),
      isContextLost: vi.fn().mockReturnValue(false),
    }
    const context = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(gl as never)
    const image = document.createElement('video')
    const crops = [crop(0.1), crop(0.2)]
    const sheet = cropSheet(crops, frame)
    const read = (out?: Uint8Array) => readVideoCrops(image, crops, sheet, out)
    return { read, gl, context, sheet, releaseVideoCropBuffers }
  }

  it('draws two triangles per player, reuses output and releases the backing store', async () => {
    const { read, gl, sheet, releaseVideoCropBuffers } = await setup()
    const first = read()
    expect(first).toHaveLength(sheet.width * sheet.height * 4)
    expect(gl.canvas).toEqual({ width: sheet.width, height: sheet.height })
    expect(gl.drawArrays.mock.calls[0]?.[2]).toBe(12)
    expect(read(first!)).toBe(first)
    expect(gl.readPixels.mock.calls[1]?.[6]).toBe(first)
    releaseVideoCropBuffers()
    expect(gl.canvas).toEqual({ width: 1, height: 1 })
    expect(read()).toHaveLength(first!.length)
    expect(gl.createProgram).toHaveBeenCalledTimes(1)
  })

  it('falls back on initialization errors and recreates a lost context', async () => {
    const { read, gl, context, releaseVideoCropBuffers } = await setup()
    releaseVideoCropBuffers()
    context.mockReturnValueOnce(null)
    expect(read()).toBeNull()
    gl.createProgram.mockReturnValueOnce(null)
    expect(read()).toBeNull()
    gl.createShader.mockReturnValueOnce(null)
    expect(read()).toBeNull()
    gl.getProgramParameter.mockReturnValueOnce(false)
    expect(read()).toBeNull()
    expect(read()).toBeInstanceOf(Uint8Array)
    gl.isContextLost.mockReturnValue(true)
    releaseVideoCropBuffers()
    expect(gl.canvas.width).toBeGreaterThan(1)
    context.mockReturnValueOnce(null)
    expect(read()).toBeNull()
    gl.isContextLost.mockReturnValue(false)
    expect(read()).toBeInstanceOf(Uint8Array)
  })

  it('never returns stale pixels after a failed upload or GPU error', async () => {
    const { read, gl } = await setup()
    gl.texImage2D.mockImplementationOnce(() => {
      throw new Error('inaccessible frame')
    })
    expect(read()).toBeNull()
    expect(gl.readPixels).not.toHaveBeenCalled()
    gl.getError.mockReturnValueOnce(1)
    expect(read()).toBeNull()
    expect(read()).toBeInstanceOf(Uint8Array)
  })
})
