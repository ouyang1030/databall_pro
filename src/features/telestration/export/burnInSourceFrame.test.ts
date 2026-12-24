import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { FrameIndex } from '@/lib/bindings'

const readVideoCrops = vi.hoisted(() => vi.fn())
const releaseVideoCropBuffers = vi.hoisted(() => vi.fn())
vi.mock('@/features/vfx/lib/videoCrops', () => ({
  readVideoCrops,
  releaseVideoCropBuffers,
}))

import { BurnInSourceFrameController } from './burnInSourceFrame'

class FakeVideo extends EventTarget {
  muted = false
  preload = ''
  playsInline = false
  src = ''
  duration = 10
  videoWidth = 1920
  videoHeight = 1080
  callbackCount = 0
  decodedOffsetMs = -2
  failLoad = false
  emitFrameOnlyDuringSeek = false
  private current = 0
  private callback:
    | ((now: number, metadata: VideoFrameCallbackMetadata) => void)
    | null = null

  load(): void {
    if (this.src) {
      queueMicrotask(() =>
        this.dispatchEvent(
          new Event(this.failLoad ? 'error' : 'loadedmetadata')
        )
      )
    }
  }

  pause(): void {}

  removeAttribute(name: string): void {
    if (name === 'src') this.src = ''
  }

  requestVideoFrameCallback(
    callback: (now: number, metadata: VideoFrameCallbackMetadata) => void
  ): number {
    this.callbackCount += 1
    this.callback = callback
    if (!this.emitFrameOnlyDuringSeek) {
      queueMicrotask(() => this.emitFrame())
    }
    return this.callbackCount
  }

  cancelVideoFrameCallback(): void {
    this.callback = null
  }

  get currentTime(): number {
    return this.current
  }

  set currentTime(value: number) {
    this.current = value
    if (this.emitFrameOnlyDuringSeek) this.emitFrame()
    queueMicrotask(() => {
      this.dispatchEvent(new Event('seeked'))
    })
  }

  private emitFrame(): void {
    this.callback?.(performance.now(), {
      mediaTime: this.current + this.decodedOffsetMs / 1000,
    } as VideoFrameCallbackMetadata)
    this.callback = null
  }
}

const frameIndex: FrameIndex = {
  fps: 25,
  count: 5,
  ptsMs: [0, 40, 80, 1000, 1040],
}

beforeEach(() => {
  readVideoCrops.mockReset()
  readVideoCrops.mockReturnValue(null)
})

describe('BurnInSourceFrameController', () => {
  it('confirms an exact original frame and reuses repeated hold PTS', async () => {
    const video = new FakeVideo()
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/original.mp4',
      frameIndex,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => `asset://${path}`,
    })

    const first = await controller.frameAt(1000)
    const held = await controller.frameAt(1000)

    expect(first.image).toBe(video)
    expect(first).toEqual(held)
    expect(first.width).toBe(1920)
    expect(video.callbackCount).toBe(1)
    expect(video.src).toBe('asset:///original.mp4')
    controller.dispose()
    expect(video.src).toBe('')
  })

  it('registers frame confirmation before seeking on WebKit-style event order', async () => {
    const video = new FakeVideo()
    video.emitFrameOnlyDuringSeek = true
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/original.mp4',
      frameIndex,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })

    await expect(controller.frameAt(1000)).resolves.toMatchObject({
      width: 1920,
      height: 1080,
    })
    expect(video.callbackCount).toBe(1)
    controller.dispose()
  })

  it('fails instead of returning a mismatched decoded frame', async () => {
    const video = new FakeVideo()
    video.decodedOffsetMs = 200
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/original.mp4',
      frameIndex,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })

    await expect(controller.frameAt(1000)).rejects.toThrow(
      'Original-video frame mismatch'
    )
    controller.dispose()
  })

  it('fetches the next picture before it is asked for', async () => {
    const video = new FakeVideo()
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/original.mp4',
      frameIndex,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })

    await controller.frameAt(0)
    controller.prepare(40)
    await vi.waitFor(() => expect(video.currentTime).toBeCloseTo(0.042))
    expect((await controller.frameAt(40)).id).toBe(40)
    expect(video.callbackCount).toBe(2)
    controller.dispose()
  })

  it('finishes a picture on its way before it goes to another one', async () => {
    const video = new FakeVideo()
    const seeks: number[] = []
    video.addEventListener('seeked', () => seeks.push(video.currentTime))
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/original.mp4',
      frameIndex,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })

    await controller.frameAt(0)
    controller.prepare(40)
    expect((await controller.frameAt(1000)).id).toBe(1000)
    expect(seeks).toEqual([0.002, 0.042, 1.002])
    controller.dispose()
  })

  it('asks again for a picture that could not be prepared', async () => {
    const video = new FakeVideo()
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/original.mp4',
      frameIndex,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })

    await controller.frameAt(0)
    video.decodedOffsetMs = 200
    controller.prepare(1000)
    await new Promise(resolve => setTimeout(resolve, 0))
    const confirmations = video.callbackCount
    video.decodedOffsetMs = -2
    expect((await controller.frameAt(1000)).id).toBe(1000)
    expect(video.callbackCount).toBe(confirmations + 1)
    controller.dispose()
  })

  it('names the picture, the same one through a freeze', async () => {
    const video = new FakeVideo()
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/original.mp4',
      frameIndex,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })

    const first = await controller.frameAt(40)
    expect((await controller.frameAt(41)).id).toBe(first.id)
    expect((await controller.frameAt(80)).id).not.toBe(first.id)
    controller.dispose()
  })

  it('copies the picture as it is in the file, once through a freeze', async () => {
    readVideoCrops.mockImplementation((_image, _crops, _sheet, destination) =>
      destination.fill(88)
    )
    const putImageData = vi.fn()
    const getContext = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({
        createImageData: (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
        }),
        putImageData,
      } as unknown as RenderingContext)
    const video = new FakeVideo()
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/original.mp4',
      frameIndex,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })

    const { image, width, height } = await controller.frameAt(40)
    expect(image).toBeInstanceOf(HTMLCanvasElement)
    expect(image).toMatchObject({ width, height })
    expect(readVideoCrops.mock.calls[0]?.[0]).toBe(video)
    expect(putImageData.mock.calls[0]?.[0].data[0]).toBe(88)

    expect((await controller.frameAt(41)).image).toBe(image)
    expect(readVideoCrops).toHaveBeenCalledTimes(1)
    expect((await controller.frameAt(80)).image).toBe(image)
    expect(putImageData).toHaveBeenCalledTimes(2)
    expect(putImageData.mock.calls[1]?.[0]).toBe(
      putImageData.mock.calls[0]?.[0]
    )
    expect(getContext).toHaveBeenCalledTimes(1)

    // Outlines are read from the video itself.
    expect((await controller.frameIfAvailable(80))?.image).toBe(video)
    expect(readVideoCrops).toHaveBeenCalledTimes(2)
    controller.dispose()
    expect(image).toMatchObject({ width: 1, height: 1 })
    expect(releaseVideoCropBuffers).toHaveBeenCalled()
    getContext.mockRestore()
  })

  it('goes without a picture the export can do without, and stops asking', async () => {
    const video = new FakeVideo()
    video.decodedOffsetMs = 200
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/original.mp4',
      frameIndex,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })

    for (const ms of [0, 40, 1000, 1040, 0]) {
      expect(await controller.frameIfAvailable(ms)).toBeNull()
    }
    // The third failure was the last seek.
    expect(video.currentTime).toBeCloseTo(1.002)
    controller.dispose()
  })

  it('still ends a cancelled export while going without pictures', async () => {
    const abort = new AbortController()
    abort.abort()
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/original.mp4',
      frameIndex,
      signal: abort.signal,
      createVideo: () => new FakeVideo() as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })
    await expect(controller.frameIfAvailable(0)).rejects.toMatchObject({
      name: 'AbortError',
    })
    controller.dispose()
  })

  it('asks for the file once, and only when a picture is needed', async () => {
    const video = new FakeVideo()
    let ready!: (path: string) => void
    const inputPath = vi.fn(
      () => new Promise<string>(resolve => (ready = resolve))
    )
    const controller = new BurnInSourceFrameController({
      inputPath,
      frameIndex,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => `asset://${path}`,
    })
    expect(inputPath).not.toHaveBeenCalled()

    const first = controller.frameAt(0)
    await vi.waitFor(() => expect(inputPath).toHaveBeenCalled())
    expect(video.src).toBe('')
    ready('/proxy.mp4')
    expect((await first).id).toBe(0)
    expect(video.src).toBe('asset:///proxy.mp4')
    await controller.frameAt(1000)
    expect(inputPath).toHaveBeenCalledTimes(1)
    controller.dispose()
  })

  it('names the reason when there is no file to read', async () => {
    const controller = new BurnInSourceFrameController({
      inputPath: () => Promise.reject(new Error('all encoders failed')),
      frameIndex,
      createVideo: () => new FakeVideo() as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })
    await expect(controller.frameAt(0)).rejects.toThrow('all encoders failed')
    expect(await controller.frameIfAvailable(0)).toBeNull()
    controller.dispose()
  })

  it('does not wait for the file once the export is cancelled', async () => {
    const video = new FakeVideo()
    const abort = new AbortController()
    const controller = new BurnInSourceFrameController({
      inputPath: () => new Promise(() => {}),
      frameIndex,
      signal: abort.signal,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })
    const picture = controller.frameIfAvailable(0)
    abort.abort()
    await expect(picture).rejects.toMatchObject({ name: 'AbortError' })
    expect(video.src).toBe('')
    controller.dispose()
  })

  it('surfaces original-video decode failure', async () => {
    const video = new FakeVideo()
    video.failLoad = true
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/broken.mp4',
      frameIndex,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })

    await expect(controller.frameAt(0)).rejects.toThrow(
      'Original-video decoder failed'
    )
    controller.dispose()
  })

  it('stops waiting immediately when export is cancelled', async () => {
    const video = new FakeVideo()
    const abort = new AbortController()
    abort.abort()
    const controller = new BurnInSourceFrameController({
      inputPath: async () => '/original.mp4',
      frameIndex,
      signal: abort.signal,
      createVideo: () => video as unknown as HTMLVideoElement,
      resolveSource: path => path,
    })

    await expect(controller.frameAt(0)).rejects.toMatchObject({
      name: 'AbortError',
    })
    controller.dispose()
  })
})
