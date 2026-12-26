import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Detection } from '../types'
import {
  capturePlayerCutout,
  getPlayerCutoutImage,
  createMovePlayerDraft,
  keyPitchPixels,
  liftCutoutColours,
  pitchKeyAlpha,
  playerCaptureRect,
  sharpenPlayerForeground,
  primePlayerCutouts,
} from './playerCutout'

describe('pitchKeyAlpha', () => {
  it('removes bright green pitch pixels', () => {
    expect(pitchKeyAlpha(55, 130, 48, 255)).toBeLessThan(10)
  })

  it('retains black, white and coloured kit pixels', () => {
    expect(pitchKeyAlpha(12, 20, 12, 255)).toBeGreaterThan(240)
    expect(pitchKeyAlpha(230, 235, 225, 255)).toBeGreaterThan(240)
    expect(pitchKeyAlpha(190, 35, 30, 255)).toBeGreaterThan(240)
    expect(pitchKeyAlpha(30, 55, 180, 255)).toBeGreaterThan(240)
  })
})

describe('keyPitchPixels', () => {
  it('keys the pitch and feathers crop edges in place', () => {
    const width = 3
    const height = 3
    const pixels = new Uint8ClampedArray(width * height * 4)
    for (let i = 0; i < width * height; i++) {
      pixels.set([50, 125, 45, 255], i * 4)
    }
    // Central red shirt survives, with partial alpha because this synthetic
    // player is only one pixel wide and therefore entirely silhouette edge.
    pixels.set([190, 35, 30, 255], (1 * width + 1) * 4)

    keyPitchPixels(pixels, width, height)

    expect(pixels[(1 * width + 1) * 4 + 3]).toBeGreaterThan(120)
    expect(pixels[3]).toBe(0)
    expect(pixels[(1 * width + 0) * 4 + 3]).toBe(0)
  })

  it('removes an edge-connected painted pitch line with the grass', () => {
    const width = 7
    const height = 5
    const pixels = new Uint8ClampedArray(width * height * 4)
    for (let i = 0; i < width * height; i++) {
      pixels.set([50, 125, 45, 255], i * 4)
    }
    for (let x = 0; x < width; x++) {
      pixels.set([205, 210, 202, 255], (2 * width + x) * 4)
    }

    keyPitchPixels(pixels, width, height)

    expect(pixels[(2 * width + 3) * 4 + 3]).toBe(0)
  })

  it('preserves a white kit inside the detected-player bounds', () => {
    const width = 9
    const height = 9
    const pixels = new Uint8ClampedArray(width * height * 4)
    for (let i = 0; i < width * height; i++) {
      pixels.set([50, 125, 45, 255], i * 4)
    }
    // The white shirt directly touches pitch-coloured pixels, which used to
    // let the painted-line flood fill erase it from the cutout.
    for (let y = 2; y <= 5; y++) {
      pixels.set([220, 224, 218, 255], (y * width + 4) * 4)
    }

    keyPitchPixels(pixels, width, height, {
      left: 3,
      top: 1,
      right: 5,
      bottom: 7,
    })

    expect(pixels[(3 * width + 4) * 4 + 3]).toBe(255)
    expect(pixels[3]).toBe(0)
  })

  it('retains a green kit region enclosed by the player silhouette', () => {
    const width = 7
    const height = 7
    const pixels = new Uint8ClampedArray(width * height * 4)
    for (let i = 0; i < width * height; i++) {
      pixels.set([50, 125, 45, 255], i * 4)
    }
    // A connected dark outline represents the body around a green shirt.
    for (let y = 2; y <= 4; y++) {
      for (let x = 2; x <= 4; x++) {
        pixels.set([18, 22, 20, 255], (y * width + x) * 4)
      }
    }
    pixels.set([35, 118, 42, 255], (3 * width + 3) * 4)

    keyPitchPixels(pixels, width, height)

    expect(pixels[(3 * width + 3) * 4 + 3]).toBe(255)
    expect(pixels[3]).toBe(0)
  })
})

describe('sharpenPlayerForeground', () => {
  it('increases foreground edge contrast without changing alpha', () => {
    const width = 5
    const height = 5
    const pixels = new Uint8ClampedArray(width * height * 4)
    for (let y = 1; y <= 3; y++) {
      for (let x = 1; x <= 3; x++) {
        pixels.set([100, 100, 100, 255], (y * width + x) * 4)
      }
    }
    const center = (2 * width + 2) * 4
    pixels.set([150, 140, 130, 255], center)
    const alphaBefore = pixels[center + 3]

    sharpenPlayerForeground(pixels, width, height)

    expect(pixels[center]).toBeGreaterThan(150)
    expect(pixels[center + 1]).toBeGreaterThan(140)
    expect(pixels[center + 2]).toBeGreaterThan(130)
    expect(pixels[center + 3]).toBe(alphaBefore)
    expect(pixels[3]).toBe(0)
  })
})

describe('liftCutoutColours', () => {
  it('matches the contrast and saturation the canvas filter used to add', () => {
    // contrast(1.12) saturate(1.06), as WebKit and Chromium define them.
    const pixels = new Uint8ClampedArray([200, 60, 60, 255, 128, 128, 128, 255])
    liftCutoutColours(pixels)
    expect([...pixels.slice(0, 4)]).toEqual([216, 50, 50, 255])
    expect([...pixels.slice(4)]).toEqual([128, 128, 128, 255])
  })

  it('leaves the keyed-out grass alone', () => {
    const pixels = new Uint8ClampedArray([40, 120, 40, 0])
    liftCutoutColours(pixels)
    expect([...pixels]).toEqual([40, 120, 40, 0])
  })
})

describe('playerCaptureRect', () => {
  it('snaps the padded crop to native video pixels', () => {
    const rect = playerCaptureRect([0.2, 0.3, 0.1, 0.4], 1920, 1080)

    expect(rect).toEqual({ x: 326, y: 254, width: 308, height: 537 })
    expect(Number.isInteger(rect?.x)).toBe(true)
    expect(Number.isInteger(rect?.width)).toBe(true)
  })
})

describe('createMovePlayerDraft', () => {
  const video = {} as HTMLVideoElement
  const player: Detection = {
    cls: 'player',
    bbox: [0.2, 0.3, 0.1, 0.4],
    conf: 0.9,
  }

  it('starts a drag from an untracked visible player', () => {
    const capture = vi.fn().mockReturnValue({
      dataUrl: 'data:image/png;base64,test',
      size: [0.12, 0.44],
      anchor: [0.5, 0.95],
    })

    const result = createMovePlayerDraft(
      video,
      [player],
      [0.25, 0.5],
      capture,
      () => 'move-1'
    )

    expect(result).toEqual({
      status: 'ok',
      effect: {
        id: 'move-1',
        kind: 'movePlayer',
        source: [0.25, 0.7],
        target: [0.25, 0.7],
        cutoutDataUrl: 'data:image/png;base64,test',
        cutoutSize: [0.12, 0.44],
        cutoutAnchor: [0.5, 0.95],
        arrowColor: '#ef4444',
        arrowWidth: 5,
      },
    })
    expect(capture).toHaveBeenCalledWith(video, player.bbox)
  })

  it('does not start when the press misses every player', () => {
    const capture = vi.fn()
    expect(createMovePlayerDraft(video, [player], [0.8, 0.8], capture)).toEqual(
      { status: 'no-player' }
    )
    expect(capture).not.toHaveBeenCalled()
  })
})

describe('primePlayerCutouts', () => {
  /** An <img> whose decode the test fails by hand, as a truncated PNG does. */
  function stubFailingImages() {
    const created: (HTMLImageElement & { fail: () => void })[] = []
    function StubImage() {
      const img = document.createElement('img') as HTMLImageElement & {
        fail: () => void
      }
      let complete = false
      Object.defineProperty(img, 'complete', { get: () => complete })
      Object.defineProperty(img, 'naturalWidth', { get: () => 0 })
      img.fail = () => {
        complete = true
        img.dispatchEvent(new Event('error'))
      }
      created.push(img)
      return img
    }
    vi.stubGlobal('Image', StubImage)
    return created
  }

  it('does not hang on a cutout whose decode already failed', async () => {
    // The first prime (on clip open) rejected and left the failed image in
    // the cache; the export's prime then waited for events that never come.
    const created = stubFailingImages()
    const effect = { cutoutDataUrl: 'data:image/png;base64,broken-a' }

    const first = primePlayerCutouts([effect])
    created[0]?.fail()
    await expect(first).rejects.toThrow('cutout decode failed')

    const second = primePlayerCutouts([effect])
    expect(created).toHaveLength(2)
    created[1]?.fail()
    await expect(second).rejects.toThrow('cutout decode failed')
    vi.unstubAllGlobals()
  })

  it('stops waiting as soon as the export is cancelled', async () => {
    stubFailingImages()
    const controller = new AbortController()
    const pending = primePlayerCutouts(
      [{ cutoutDataUrl: 'data:image/png;base64,slow-b' }],
      controller.signal
    )
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
    vi.unstubAllGlobals()
  })
})

describe('captured and persisted cutouts', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  const video = Object.assign(document.createElement('video'), {})
  Object.defineProperties(video, {
    videoWidth: { value: 160 },
    videoHeight: { value: 90 },
  })
  const box: [number, number, number, number] = [0.4, 0.2, 0.1, 0.5]
  function canvas() {
    const drawImage = vi.fn()
    const getImageData = vi.fn(
      (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4).fill(255),
      })
    )
    const putImageData = vi.fn()
    const ctx = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue({ drawImage, getImageData, putImageData } as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'player.png'
    )
    return { drawImage, ctx, getImageData, putImageData }
  }

  it('caches a native-resolution capture and lifts its colours only once', async () => {
    const { drawImage, putImageData } = canvas()
    const crop = playerCaptureRect(box, 160, 90)!
    const player = capturePlayerCutout(video, box)!
    expect(player.size).toEqual([crop.width / 160, crop.height / 90])
    expect(player.anchor[0]).toBeCloseTo((72 - crop.x) / crop.width)
    expect(player.anchor[1]).toBeCloseTo((63 - crop.y) / crop.height)
    expect(drawImage).toHaveBeenCalledWith(
      video,
      crop.x,
      crop.y,
      crop.width,
      crop.height,
      0,
      0,
      crop.width,
      crop.height
    )
    await primePlayerCutouts([{ cutoutDataUrl: player.dataUrl }])
    const image = getPlayerCutoutImage(player.dataUrl)
    expect(image).toBeInstanceOf(HTMLCanvasElement)
    expect(getPlayerCutoutImage(player.dataUrl)).toBe(image)
    expect(putImageData).toHaveBeenCalledTimes(2)
  })

  it('rejects invalid boxes, missing video metadata and blocked canvas reads', () => {
    const { ctx, getImageData } = canvas()
    expect(capturePlayerCutout(document.createElement('video'), box)).toBeNull()
    expect(capturePlayerCutout(video, [0, 0, 0, 1])).toBeNull()
    expect(capturePlayerCutout(video, [2, 2, 0.1, 0.1])).toBeNull()
    ctx.mockReturnValueOnce(null)
    expect(capturePlayerCutout(video, box)).toBeNull()
    getImageData.mockImplementationOnce(() => {
      throw new Error('tainted')
    })
    expect(capturePlayerCutout(video, box)).toBeNull()
  })

  it('reuses an in-progress preview decode in concurrent export requests', async () => {
    canvas()
    const img = document.createElement('img')
    let ready = false
    Object.defineProperties(img, {
      complete: { get: () => ready },
      naturalWidth: { get: () => (ready ? 5 : 0) },
      naturalHeight: { get: () => (ready ? 8 : 0) },
    })
    const create = vi.fn(function () {
      return img
    })
    vi.stubGlobal('Image', create)
    const cutoutDataUrl = 'saved-player.png'
    expect(getPlayerCutoutImage(cutoutDataUrl)).toBeNull()
    expect(getPlayerCutoutImage(cutoutDataUrl)).toBeNull()
    const loading = primePlayerCutouts([{ cutoutDataUrl }, { cutoutDataUrl }])
    ready = true
    img.dispatchEvent(new Event('load'))
    await loading
    expect(create).toHaveBeenCalledTimes(1)
    expect(getPlayerCutoutImage(cutoutDataUrl)).toMatchObject({
      width: 5,
      height: 8,
    })
  })

  it('fails a stalled decode and supports a later ready image', async () => {
    vi.useFakeTimers()
    let ready = false
    vi.stubGlobal('Image', function () {
      const image = document.createElement('img')
      Object.defineProperties(image, {
        complete: { value: ready },
        naturalWidth: { value: ready ? 10 : 0 },
        naturalHeight: { value: 10 },
      })
      return image
    })
    const failed = expect(
      primePlayerCutouts([{ cutoutDataUrl: 'stalled' }])
    ).rejects.toThrow('timed out')
    await vi.runAllTimersAsync()
    await failed
    ready = true
    const { ctx } = canvas()
    ctx.mockReturnValueOnce(null)
    expect(getPlayerCutoutImage('ready')).toBeInstanceOf(HTMLImageElement)
    await primePlayerCutouts([{ cutoutDataUrl: 'another-ready' }])
  })
})
