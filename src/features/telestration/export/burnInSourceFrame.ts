import { convertFileSrc } from '@tauri-apps/api/core'

import type { FrameIndex } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import {
  effectiveFps,
  frameOfTime,
  snapMsToFramePts,
} from '@/features/vfx/lib/frameNav'
import {
  readVideoCrops,
  releaseVideoCropBuffers,
} from '@/features/vfx/lib/videoCrops'
import type { DrawSourceFrame } from '@/features/vfx/drawers/types'

const DEFAULT_TIMEOUT_MS = 10_000
/** Failed pictures after which an export that can do without stops asking. A
 *  file the webview cannot decode takes the whole timeout every time. */
const MAX_FAILURES = 3

export interface BurnInSourceFrameOptions {
  /** Gives the file to read. Asked once, with the first picture. */
  inputPath: () => Promise<string>
  frameIndex: FrameIndex | null
  timeoutMs?: number
  createVideo?: () => HTMLVideoElement
  resolveSource?: (path: string) => string
  signal?: AbortSignal
}

function waitForEvent(
  target: HTMLVideoElement,
  eventName: 'loadedmetadata' | 'seeked',
  timeoutMs: number,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Burn-in export was cancelled', 'AbortError'))
      return
    }
    const timeout = window.setTimeout(() => {
      cleanup()
      reject(new Error(`Timed out waiting for video ${eventName}`))
    }, timeoutMs)
    const onSuccess = () => {
      cleanup()
      resolve()
    }
    const onError = () => {
      cleanup()
      reject(new Error(`Original-video decoder failed during ${eventName}`))
    }
    const onAbort = () => {
      cleanup()
      reject(new DOMException('Burn-in export was cancelled', 'AbortError'))
    }
    const cleanup = () => {
      window.clearTimeout(timeout)
      target.removeEventListener(eventName, onSuccess)
      target.removeEventListener('error', onError)
      signal?.removeEventListener('abort', onAbort)
    }
    target.addEventListener(eventName, onSuccess, { once: true })
    target.addEventListener('error', onError, { once: true })
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** What `work` gives, or the end of the export if that comes first. */
function unlessAborted<T>(
  work: Promise<T>,
  signal: AbortSignal | undefined
): Promise<T> {
  return new Promise((resolve, reject) => {
    const onAbort = () =>
      reject(new DOMException('Burn-in export was cancelled', 'AbortError'))
    if (signal?.aborted) onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })
    work
      .then(resolve, reject)
      .finally(() => signal?.removeEventListener('abort', onAbort))
  })
}

function frameToleranceMs(index: FrameIndex | null, frame: number): number {
  const pts = index?.ptsMs ?? []
  const current = pts[frame]
  if (current !== undefined) {
    const next = pts[frame + 1]
    const previous = pts[frame - 1]
    const interval =
      next !== undefined
        ? next - current
        : previous !== undefined
          ? current - previous
          : 1000 / effectiveFps(index)
    if (Number.isFinite(interval) && interval > 0) {
      return interval / 2 + 1
    }
  }
  return 500 / effectiveFps(index) + 1
}

/**
 * Decoder surface for effects that read the picture during an export: the
 * magnifier and the outlines of players in front of what is drawn on the
 * pitch. It reads its own file, not the editor's video, and confirms the
 * requested frame independently of what is played there.
 */
export class BurnInSourceFrameController {
  private readonly video: HTMLVideoElement
  private readonly inputPath: () => Promise<string>
  private readonly resolveSource: (path: string) => string
  private readonly frameIndex: FrameIndex | null
  private readonly timeoutMs: number
  private readonly signal: AbortSignal | undefined
  private ready: Promise<void> | null = null
  /** The picture asked for last, on its way or there. */
  private latest: { ptsMs: number; frame: Promise<DrawSourceFrame> } | null =
    null
  private copied: DrawSourceFrame | null = null
  private surface: {
    canvas: HTMLCanvasElement
    ctx: CanvasRenderingContext2D
    copy: ImageData
  } | null = null
  private failures = 0

  constructor({
    inputPath,
    frameIndex,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    createVideo = () => document.createElement('video'),
    resolveSource = convertFileSrc,
    signal,
  }: BurnInSourceFrameOptions) {
    this.video = createVideo()
    this.frameIndex = frameIndex
    this.timeoutMs = timeoutMs
    this.signal = signal
    // Without it the pixels cannot be read back where the asset protocol is
    // another origin.
    this.video.crossOrigin = 'anonymous'
    this.video.muted = true
    this.video.preload = 'auto'
    this.video.playsInline = true
    this.inputPath = inputPath
    this.resolveSource = resolveSource
  }

  /** For outlines, which the export can do without: null when the picture
   *  cannot be had. */
  async frameIfAvailable(sourceMs: number): Promise<DrawSourceFrame | null> {
    if (this.failures >= MAX_FAILURES) return null
    try {
      return await this.seekTo(sourceMs)
    } catch (error) {
      if (this.signal?.aborted) throw error
      this.failures += 1
      logger.warn('[telestration] no picture for an exported frame', {
        sourceMs,
        error,
      })
      return null
    }
  }

  // WebKit's 2D canvas uses screen colours for video. Read the file colours
  // through WebGL into one reusable ImageData, consumed before the next seek.
  private inFileColours(frame: DrawSourceFrame): DrawSourceFrame {
    const { image, width, height } = frame
    if (
      this.surface?.canvas.width !== width ||
      this.surface.canvas.height !== height
    ) {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) return frame
      this.surface = { canvas, ctx, copy: ctx.createImageData(width, height) }
    }
    const { canvas, ctx, copy } = this.surface
    const pixels = readVideoCrops(
      image,
      [{ x: 0, y: 0, width: 1, height: 1 }],
      {
        cellWidth: width,
        cellHeight: height,
        columns: 1,
        width,
        height,
      },
      new Uint8Array(copy.data.buffer)
    )
    if (!pixels) return frame
    ctx.putImageData(copy, 0, 0)
    return { ...frame, image: canvas }
  }

  /** For copying the picture into a drawing. */
  async frameAt(sourceMs: number): Promise<DrawSourceFrame> {
    const frame = await this.seekTo(sourceMs)
    if (this.copied?.id !== frame.id) this.copied = this.inFileColours(frame)
    return this.copied
  }

  /** Start on the picture needed next. The one before must have been drawn: the
   *  video moves on from it. */
  prepare(sourceMs: number): void {
    // Whoever needs the picture asks again and gets the error.
    this.seekTo(sourceMs).catch(() => undefined)
  }

  private seekTo(sourceMs: number): Promise<DrawSourceFrame> {
    const ptsMs = snapMsToFramePts(this.frameIndex, sourceMs)
    if (this.latest?.ptsMs === ptsMs) return this.latest.frame
    const latest = { ptsMs, frame: this.read(ptsMs, this.latest?.frame) }
    this.latest = latest
    latest.frame.catch(() => {
      if (this.latest === latest) this.latest = null
    })
    return latest.frame
  }

  private async read(
    ptsMs: number,
    before: Promise<unknown> | undefined
  ): Promise<DrawSourceFrame> {
    // One seek at a time: a second one would take over the first one's events.
    await before?.catch(() => undefined)
    await this.ensureReady()
    await this.seekAndConfirm(ptsMs)
    if (this.video.videoWidth <= 0 || this.video.videoHeight <= 0) {
      throw new Error('Original-video decoder returned an empty frame')
    }
    return {
      id: ptsMs,
      image: this.video,
      width: this.video.videoWidth,
      height: this.video.videoHeight,
    }
  }

  dispose(): void {
    this.latest = null
    this.copied = null
    if (this.surface) {
      this.surface.canvas.width = this.surface.canvas.height = 1
      this.surface = null
      releaseVideoCropBuffers()
    }
    this.video.pause()
    this.video.removeAttribute('src')
    this.video.load()
  }

  private async seekAndConfirm(ptsMs: number): Promise<void> {
    if (this.signal?.aborted) {
      throw new DOMException('Burn-in export was cancelled', 'AbortError')
    }
    if (typeof this.video.requestVideoFrameCallback !== 'function') {
      throw new Error(
        'Exact Magnifier export requires requestVideoFrameCallback support'
      )
    }
    const frame = frameOfTime(this.frameIndex, ptsMs / 1000)
    const toleranceMs = frameToleranceMs(this.frameIndex, frame)
    const targetSec = Math.min(
      Number.isFinite(this.video.duration) ? this.video.duration : Infinity,
      (ptsMs + 2) / 1000
    )

    await new Promise<void>((resolve, reject) => {
      if (this.signal?.aborted) {
        reject(new DOMException('Burn-in export was cancelled', 'AbortError'))
        return
      }
      let callbackHandle = 0
      let seekComplete = false
      let lastMediaTimeMs: number | null = null
      let settled = false
      const isTargetFrame = (mediaTimeMs: number) =>
        Math.abs(mediaTimeMs - ptsMs) <= toleranceMs
      const cleanup = () => {
        window.clearTimeout(timeout)
        this.video.removeEventListener('seeked', onSeeked)
        this.video.removeEventListener('error', onError)
        this.signal?.removeEventListener('abort', onAbort)
        if (callbackHandle !== 0) {
          this.video.cancelVideoFrameCallback(callbackHandle)
          callbackHandle = 0
        }
      }
      const finish = (error?: Error) => {
        if (settled) return
        settled = true
        cleanup()
        if (error) reject(error)
        else resolve()
      }
      const onAbort = () => {
        finish(new DOMException('Burn-in export was cancelled', 'AbortError'))
      }
      const onError = () => {
        finish(new Error('Original-video decoder failed during seeked'))
      }
      const armFrameConfirmation = () => {
        if (settled || callbackHandle !== 0) return
        callbackHandle = this.video.requestVideoFrameCallback(
          (_now, metadata) => {
            callbackHandle = 0
            lastMediaTimeMs = metadata.mediaTime * 1000
            if (!seekComplete) return
            if (isTargetFrame(lastMediaTimeMs)) {
              finish()
            } else {
              finish(
                new Error(
                  `Original-video frame mismatch: requested ${ptsMs.toFixed(1)}ms, decoded ${lastMediaTimeMs.toFixed(1)}ms`
                )
              )
            }
          }
        )
      }
      const onSeeked = () => {
        seekComplete = true
        if (lastMediaTimeMs !== null && isTargetFrame(lastMediaTimeMs)) {
          finish()
          return
        }
        // A frame callback can run before the seeked event. If it represented
        // the old frame, arm a second callback for the newly presented frame.
        armFrameConfirmation()
      }
      const timeout = window.setTimeout(() => {
        finish(new Error('Timed out confirming original-video export frame'))
      }, this.timeoutMs)
      this.video.addEventListener('seeked', onSeeked, { once: true })
      this.video.addEventListener('error', onError, { once: true })
      this.signal?.addEventListener('abort', onAbort, { once: true })
      // Register rVFC before changing currentTime. Some WebKit builds present
      // the target frame before dispatching `seeked`; registering afterwards
      // misses the only callback and stalls Magnifier export.
      armFrameConfirmation()
      this.video.currentTime = targetSec
    })
  }

  private ensureReady(): Promise<void> {
    this.ready ??= this.open()
    return this.ready
  }

  private async open(): Promise<void> {
    const path = await unlessAborted(this.inputPath(), this.signal)
    const loaded = waitForEvent(
      this.video,
      'loadedmetadata',
      this.timeoutMs,
      this.signal
    )
    this.video.src = this.resolveSource(path)
    this.video.load()
    await loaded
  }
}
