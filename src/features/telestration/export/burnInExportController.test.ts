import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const commandMocks = vi.hoisted(() => ({
  beginBurnInExport: vi.fn(),
  pushBurnInOverlayBatch: vi.fn(),
  finishBurnInExport: vi.fn(),
  cancelBurnInExport: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({ commands: commandMocks }))

import { runBurnInExport } from './burnInExportController'
import type { OverlayEncoder } from './overlayEncoder'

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
    const drawFrame = vi.fn(() => true)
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
        drawFrame: () => true,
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
        drawFrame: () => true,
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
          return true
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
      drawFrame: () => true,
    })

    expect(maxBatchFrames).toBe(1)
    expect(commandMocks.pushBurnInOverlayBatch).toHaveBeenCalledTimes(9000)
  })

  describe('with pictures encoded side by side', () => {
    const ctx = { setTransform: vi.fn(), clearRect: vi.fn() }
    /** Gives out the PNGs when the test says so. */
    function encoderByHand(ahead: number) {
      const pictures: {
        done: (png: string) => void
        fail: (error: Error) => void
      }[] = []
      const encoder: OverlayEncoder = {
        ctx: ctx as unknown as CanvasRenderingContext2D,
        blank: 'blank',
        ahead,
        encode: () =>
          new Promise((done, fail) => pictures.push({ done, fail })),
        dispose: vi.fn(),
      }
      return { encoder, pictures }
    }
    const sent = () =>
      commandMocks.pushBurnInOverlayBatch.mock.calls.map(
        ([, start, frames]) => [start, ...frames]
      )
    const start = (
      encoder: OverlayEncoder,
      options: Partial<Parameters<typeof runBurnInExport>[0]> = {}
    ) =>
      runBurnInExport({
        request,
        presentationDurationSec: 0.5,
        width: 100,
        height: 50,
        drawFrame: () => true,
        createEncoder: () => Promise.resolve(encoder),
        ...options,
      })

    it('draws a few pictures ahead and sends them in order', async () => {
      const { encoder, pictures } = encoderByHand(2)
      const drawFrame = vi.fn(() => true)
      const progress: number[] = []
      const exported = start(encoder, {
        drawFrame,
        onRenderProgress: value => progress.push(value),
      })

      // The fourth one waits until the first one is sent.
      await vi.waitFor(() => expect(pictures).toHaveLength(3))
      pictures[2]?.done('c')
      pictures[1]?.done('b')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(drawFrame).toHaveBeenCalledTimes(3)
      expect(sent()).toEqual([])

      pictures[0]?.done('a')
      await vi.waitFor(() => expect(pictures).toHaveLength(5))
      pictures[4]?.done('e')
      pictures[3]?.done('d')
      await expect(exported).resolves.toBe('/output.mp4')
      expect(sent()).toEqual([
        [0, 'a'],
        [1, 'b'],
        [2, 'c'],
        [3, 'd'],
        [4, 'e'],
      ])
      expect(progress).toEqual([20, 40, 60, 80, 100])
      expect(encoder.dispose).toHaveBeenCalled()
    })

    it.each(['ltr', 'rtl'] as const)(
      'writes text %s like the page',
      async dir => {
        document.documentElement.dir = dir
        const { encoder } = encoderByHand(2)
        const seen: string[] = []
        await start(encoder, {
          drawFrame: ({ direction }) => {
            seen.push(direction)
            return false
          },
        })
        expect(new Set(seen)).toEqual(new Set([dir]))
        document.documentElement.dir = ''
      }
    )

    it('encodes nothing for the frames without drawings', async () => {
      const { encoder, pictures } = encoderByHand(2)
      const exported = start(encoder, {
        drawFrame: (_ctx, timeSec) => timeSec === 0.2,
      })
      await vi.waitFor(() => expect(pictures).toHaveLength(1))
      pictures[0]?.done('drawn')
      await exported
      expect(pictures).toHaveLength(1)
      expect(sent().map(([, png]) => png)).toEqual([
        'blank',
        'blank',
        'drawn',
        'blank',
        'blank',
      ])
    })

    it('ends the export when a picture cannot be encoded', async () => {
      const { encoder, pictures } = encoderByHand(2)
      const exported = start(encoder)
      await vi.waitFor(() => expect(pictures).toHaveLength(3))
      pictures[0]?.done('a')
      pictures[1]?.fail(new Error('out of memory'))
      await expect(exported).rejects.toThrow('out of memory')
      expect(sent()).toEqual([[0, 'a']])
      expect(encoder.dispose).toHaveBeenCalled()
      expect(commandMocks.cancelBurnInExport).toHaveBeenCalled()
      expect(commandMocks.finishBurnInExport).not.toHaveBeenCalled()
    })

    it('sends nothing more once it is cancelled', async () => {
      const { encoder, pictures } = encoderByHand(2)
      const abort = new AbortController()
      const exported = start(encoder, { signal: abort.signal })
      await vi.waitFor(() => expect(pictures).toHaveLength(3))
      abort.abort()
      expect(commandMocks.cancelBurnInExport).toHaveBeenCalled()
      for (const picture of pictures) picture.done('late')
      await expect(exported).rejects.toMatchObject({ name: 'AbortError' })
      expect(sent()).toEqual([])
      expect(encoder.dispose).toHaveBeenCalled()
    })
  })
})
