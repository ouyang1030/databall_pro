import { logger } from '@/lib/logger'

import { blobToBase64 } from './blobToBase64'
import type { EncodedOverlay, OverlayPicture } from './overlayEncoder.worker'

const MAX_WORKERS = 4

/** What the pictures of an export are drawn on, and what makes PNGs of them. */
export interface OverlayEncoder {
  ctx: CanvasRenderingContext2D
  /** The picture without any drawing, as Base64 PNG. */
  blank: string
  /** How many pictures may wait for their PNG while the next one is drawn. */
  ahead: number
  /** The picture on the canvas as Base64 PNG. The canvas is free for the next
   *  one as soon as this returns. */
  encode: () => Promise<string>
  dispose: () => void
}

async function encodeInWorkers(
  width: number,
  height: number
): Promise<OverlayEncoder> {
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D context is unavailable')

  const waiting = new Map<
    number,
    { resolve: (png: string) => void; reject: (error: Error) => void }
  >()
  // Half the cores: FFmpeg works at the same time.
  const count = Math.max(
    1,
    Math.min(MAX_WORKERS, Math.floor(navigator.hardwareConcurrency / 2))
  )
  const workers = Array.from({ length: count }, () => {
    const worker = new Worker(
      new URL('./overlayEncoder.worker.ts', import.meta.url),
      { type: 'module' }
    )
    worker.onmessage = ({ data }: MessageEvent<EncodedOverlay>) => {
      const picture = waiting.get(data.id)
      waiting.delete(data.id)
      if ('png' in data) picture?.resolve(data.png)
      else picture?.reject(new Error(data.error))
    }
    worker.onerror = event => {
      const error = new Error(event.message || 'Overlay worker failed')
      for (const picture of waiting.values()) picture.reject(error)
      waiting.clear()
    }
    return worker
  })
  const dispose = () => {
    for (const worker of workers) worker.terminate()
  }

  let nextId = 0
  const encode = () =>
    new Promise<string>((resolve, reject) => {
      const id = nextId++
      const bitmap = canvas.transferToImageBitmap()
      waiting.set(id, { resolve, reject })
      const message: OverlayPicture = { id, bitmap }
      workers[id % count]?.postMessage(message, [bitmap])
    })

  try {
    // One from each worker, which shows that they all run.
    const [blank = ''] = await Promise.all(workers.map(encode))
    return {
      // What the drawers use is the same in both kinds of context.
      ctx: ctx as unknown as CanvasRenderingContext2D,
      blank,
      ahead: count,
      encode,
      dispose,
    }
  } catch (error) {
    dispose()
    throw error
  }
}

async function encodeOnMainThread(
  width: number,
  height: number
): Promise<OverlayEncoder> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D context is unavailable')

  const encode = async () => {
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(result => {
        if (result) resolve(result)
        else reject(new Error('Failed to encode overlay frame as PNG'))
      }, 'image/png')
    })
    return blobToBase64(blob)
  }
  return {
    ctx,
    blank: await encode(),
    ahead: 0,
    encode,
    dispose: () => undefined,
  }
}

/**
 * PNGs are made in workers: one takes about 14 ms at 1080p and 40 to 50 ms in 4K.
 * Webviews before macOS 13.3 have no OffscreenCanvas and encode on the page's
 * own thread.
 */
export async function createOverlayEncoder(
  width: number,
  height: number
): Promise<OverlayEncoder> {
  try {
    return await encodeInWorkers(width, height)
  } catch (error) {
    logger.info('[telestration] export without overlay workers', { error })
    return encodeOnMainThread(width, height)
  }
}
