import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createOverlayEncoder } from './overlayEncoder'
import type { EncodedOverlay, OverlayPicture } from './overlayEncoder.worker'

let workers: FakeWorker[] = []
let broken = false

class FakeWorker {
  onmessage: ((event: { data: EncodedOverlay }) => void) | null = null
  onerror: ((event: { message: string }) => void) | null = null
  terminate = vi.fn()
  waiting: number[] = []

  constructor() {
    workers.push(this)
    if (broken) queueMicrotask(() => this.fail('no such script'))
  }

  postMessage({ id }: OverlayPicture, transferred: unknown[]): void {
    expect(transferred).toHaveLength(1)
    this.waiting.push(id)
    // The first picture of each worker is the one that shows it runs.
    if (this.waiting.length === 1 && id < workers.length) this.answer(id)
  }

  answer(id: number): void {
    queueMicrotask(() => this.onmessage?.({ data: { id, png: `png ${id}` } }))
  }

  fail(message: string): void {
    this.onerror?.({ message })
  }
}

class FakeOffscreenCanvas {
  getContext = () => ({ fillRect: vi.fn() })
  transferToImageBitmap = () => ({}) as ImageBitmap
}

const settled = async (picture: Promise<string>) => {
  const pending = Symbol('pending')
  return (await Promise.race([picture, Promise.resolve(pending)])) !== pending
}

describe('createOverlayEncoder', () => {
  beforeEach(() => {
    workers = []
    broken = false
    vi.stubGlobal('Worker', FakeWorker)
    vi.stubGlobal('OffscreenCanvas', FakeOffscreenCanvas)
    vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(8)
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      {} as RenderingContext
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(done =>
      done({
        arrayBuffer: () =>
          Promise.resolve(Uint8Array.from([0x50, 0x4e, 0x47]).buffer),
      } as Blob)
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('gives every picture its own PNG, whichever is ready first', async () => {
    const encoder = await createOverlayEncoder(1920, 1080)
    expect(encoder.blank).toBe('png 0')
    expect(encoder.ahead).toBe(4)

    const [first, second, third] = [
      encoder.encode(),
      encoder.encode(),
      encoder.encode(),
    ]
    workers[2]?.answer(6)
    await expect(third).resolves.toBe('png 6')
    expect(await settled(first)).toBe(false)
    workers[1]?.answer(5)
    workers[0]?.answer(4)
    await expect(Promise.all([first, second])).resolves.toEqual([
      'png 4',
      'png 5',
    ])

    encoder.dispose()
    for (const worker of workers) expect(worker.terminate).toHaveBeenCalled()
  })

  it.each([
    [2, 1],
    [4, 2],
    [32, 4],
  ])('on %i cores uses %i workers', async (cores, count) => {
    vi.spyOn(navigator, 'hardwareConcurrency', 'get').mockReturnValue(cores)
    const encoder = await createOverlayEncoder(1920, 1080)
    expect(workers).toHaveLength(count)
    expect(encoder.ahead).toBe(count)
  })

  it('says why a picture could not be encoded', async () => {
    const encoder = await createOverlayEncoder(1920, 1080)
    const picture = encoder.encode()
    workers[0]?.onmessage?.({ data: { id: 4, error: 'out of memory' } })
    await expect(picture).rejects.toThrow('out of memory')
  })

  it('leaves no picture waiting for a worker that broke', async () => {
    const encoder = await createOverlayEncoder(1920, 1080)
    const pictures = [encoder.encode(), encoder.encode()]
    workers[0]?.fail('crashed')
    for (const picture of pictures) {
      await expect(picture).rejects.toThrow('crashed')
    }
  })

  it.each([
    ['the workers do not run', () => (broken = true)],
    [
      'the webview has no OffscreenCanvas',
      () => vi.stubGlobal('OffscreenCanvas', undefined),
    ],
  ])('encodes on the page thread when %s', async (_case, breakIt) => {
    breakIt()
    const encoder = await createOverlayEncoder(1920, 1080)
    expect(encoder.blank).toBe(btoa('PNG'))
    expect(encoder.ahead).toBe(0)
    await expect(encoder.encode()).resolves.toBe(btoa('PNG'))
    for (const worker of workers) expect(worker.terminate).toHaveBeenCalled()
  })
})
