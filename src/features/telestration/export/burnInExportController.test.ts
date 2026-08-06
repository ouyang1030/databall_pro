import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const commandMocks = vi.hoisted(() => ({
  beginBurnInExport: vi.fn(),
  pushBurnInOverlayBatch: vi.fn(),
  finishBurnInExport: vi.fn(),
  cancelBurnInExport: vi.fn(),
}))

vi.mock('@/lib/bindings', () => ({ commands: commandMocks }))

import { runBurnInExport } from './burnInExportController'

function installCanvas(): void {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    value: () =>
      ({
        setTransform: vi.fn(),
        clearRect: vi.fn(),
      }) as unknown as CanvasRenderingContext2D,
  })
  Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', {
    configurable: true,
    value: (callback: (blob: Blob | null) => void) => {
      const bytes = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      ])
      callback({
        arrayBuffer: () => Promise.resolve(bytes.buffer),
      } as Blob)
    },
  })
}

const request = {
  inputPath: '/video.mp4',
  outputPath: '/output.mp4',
  fps: 10,
  durationSec: 0.5,
  quality: 'balanced' as const,
  exportId: '00000000-0000-4000-8000-000000000001',
  holds: [],
}

describe('runBurnInExport', () => {
  beforeEach(() => {
    installCanvas()
    commandMocks.beginBurnInExport.mockResolvedValue({
      status: 'ok',
      data: { exportId: request.exportId, expectedFrameCount: 5 },
    })
    commandMocks.pushBurnInOverlayBatch.mockImplementation(
      async (_id: string, start: number, frames: string[]) => ({
        status: 'ok',
        data: start + frames.length,
      })
    )
    commandMocks.finishBurnInExport.mockResolvedValue({
      status: 'ok',
      data: '/output.mp4',
    })
    commandMocks.cancelBurnInExport.mockResolvedValue({
      status: 'ok',
      data: null,
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
    delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>)
      .getContext
    delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>)
      .toBlob
  })

  it('streams ordered single-frame batches and finishes after acknowledgement', async () => {
    const drawFrame = vi.fn()
    const result = await runBurnInExport({
      request,
      presentationDurationSec: 0.5,
      width: 100,
      height: 50,
      drawFrame,
    })

    expect(result).toBe('/output.mp4')
    expect(drawFrame).toHaveBeenCalledTimes(5)
    expect(commandMocks.pushBurnInOverlayBatch).toHaveBeenCalledTimes(5)
    expect(commandMocks.pushBurnInOverlayBatch).toHaveBeenNthCalledWith(
      1,
      request.exportId,
      0,
      expect.arrayContaining([expect.any(String)])
    )
    expect(commandMocks.pushBurnInOverlayBatch.mock.calls[0]?.[2]).toHaveLength(
      1
    )
    expect(
      commandMocks.pushBurnInOverlayBatch.mock.calls[1]?.slice(0, 2)
    ).toEqual([request.exportId, 1])
    expect(commandMocks.finishBurnInExport).toHaveBeenCalledWith(
      request.exportId,
      5
    )
    expect(commandMocks.cancelBurnInExport).not.toHaveBeenCalled()
  })

  it('cancels the native session when a batch fails', async () => {
    commandMocks.pushBurnInOverlayBatch.mockResolvedValue({
      status: 'error',
      error: { message: 'broken pipe' },
    })

    await expect(
      runBurnInExport({
        request,
        presentationDurationSec: 0.5,
        width: 100,
        height: 50,
        drawFrame: () => undefined,
      })
    ).rejects.toThrow('broken pipe')
    expect(commandMocks.cancelBurnInExport).toHaveBeenCalledWith(
      request.exportId
    )
    expect(commandMocks.finishBurnInExport).not.toHaveBeenCalled()
  })

  it('cancels when native and frontend frame counts disagree', async () => {
    commandMocks.beginBurnInExport.mockResolvedValue({
      status: 'ok',
      data: { exportId: request.exportId, expectedFrameCount: 6 },
    })

    await expect(
      runBurnInExport({
        request,
        presentationDurationSec: 0.5,
        width: 100,
        height: 50,
        drawFrame: () => undefined,
      })
    ).rejects.toThrow('frame-count mismatch')
    expect(commandMocks.cancelBurnInExport).toHaveBeenCalledWith(
      request.exportId
    )
  })

  it('tears down a started session when the caller aborts during rendering', async () => {
    const abort = new AbortController()
    let draws = 0

    await expect(
      runBurnInExport({
        request,
        presentationDurationSec: 0.5,
        width: 100,
        height: 50,
        signal: abort.signal,
        drawFrame: () => {
          draws += 1
          abort.abort()
        },
      })
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(draws).toBe(1)
    expect(commandMocks.cancelBurnInExport).toHaveBeenCalledWith(
      request.exportId
    )
    expect(commandMocks.finishBurnInExport).not.toHaveBeenCalled()
  })

  it('keeps a five-minute 4K-sized render bounded to one-frame batches', async () => {
    const longRequest = {
      ...request,
      fps: 30,
      durationSec: 300,
    }
    const frameCount = 9000
    let maxBatchFrames = 0
    commandMocks.beginBurnInExport.mockResolvedValue({
      status: 'ok',
      data: { exportId: request.exportId, expectedFrameCount: frameCount },
    })
    commandMocks.pushBurnInOverlayBatch.mockImplementation(
      async (_id: string, start: number, frames: string[]) => {
        maxBatchFrames = Math.max(maxBatchFrames, frames.length)
        return { status: 'ok', data: start + frames.length }
      }
    )

    await runBurnInExport({
      request: longRequest,
      presentationDurationSec: 300,
      width: 3840,
      height: 2160,
      drawFrame: () => undefined,
    })

    expect(maxBatchFrames).toBe(1)
    expect(commandMocks.pushBurnInOverlayBatch).toHaveBeenCalledTimes(9000)
  })
})
