import type { BurnInExportRequest } from '@/lib/bindings'
import { commands } from '@/lib/tauri-bindings'
import type { VideoOverlayDimensions } from '@/features/vfx/components/VideoOverlay'
import { getBurnInFrameCount } from '@/features/vfx/lib/burnInExport'

import { createOverlayEncoder, type OverlayEncoder } from './overlayEncoder'

export interface BurnInExportControllerOptions {
  request: BurnInExportRequest
  presentationDurationSec: number
  width: number
  height: number
  /** Draws a frame on a clear canvas. False when the frame has no drawings. */
  drawFrame: (
    ctx: CanvasRenderingContext2D,
    presentationTimeSec: number,
    dims: VideoOverlayDimensions
  ) => boolean | Promise<boolean>
  onRenderProgress?: (progress: number) => void
  signal?: AbortSignal
  createEncoder?: typeof createOverlayEncoder
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new DOMException('Burn-in export was cancelled', 'AbortError')
  }
}

/**
 * Draw the transparent overlay of every frame and stream it into the Rust-owned
 * FFmpeg session. Frames are drawn one after the other, encoded side by side
 * and sent in order, one per call. Few are in flight at a time, so a slow FFmpeg
 * holds up the drawing instead of filling the memory.
 */
export async function runBurnInExport({
  request,
  presentationDurationSec,
  width,
  height,
  drawFrame,
  onRenderProgress,
  signal,
  createEncoder = createOverlayEncoder,
}: BurnInExportControllerOptions): Promise<string> {
  const frameCount = getBurnInFrameCount(presentationDurationSec, request.fps)
  if (frameCount === 0) {
    throw new Error('Cannot export burn-in stream without video metadata')
  }
  if (width <= 0 || height <= 0) {
    throw new Error('Cannot export burn-in stream without video dimensions')
  }

  let finished = false
  let encoder: OverlayEncoder | undefined
  const cancelNative = () => {
    void commands.cancelBurnInExport(request.exportId)
  }
  signal?.addEventListener('abort', cancelNative)
  try {
    throwIfAborted(signal)
    const begin = await commands.beginBurnInExport(request)
    if (begin.status === 'error') {
      throw new Error(begin.error.message)
    }
    if (begin.data.expectedFrameCount !== frameCount) {
      throw new Error(
        `Burn-in frame-count mismatch: frontend=${frameCount}, native=${begin.data.expectedFrameCount}`
      )
    }

    const dims = {
      width: Math.round(width),
      height: Math.round(height),
      dpr: 1,
    }
    encoder = await createEncoder(dims.width, dims.height)
    const { ctx, blank, ahead } = encoder
    // Text runs as in the preview, whose canvas takes this from the page.
    ctx.direction = document.documentElement.dir === 'rtl' ? 'rtl' : 'ltr'

    const send = async (frameIndex: number, png: string) => {
      throwIfAborted(signal)
      const result = await commands.pushBurnInOverlayBatch(
        request.exportId,
        frameIndex,
        [png]
      )
      if (result.status === 'error') {
        throw new Error(result.error.message)
      }
      const expectedNext = frameIndex + 1
      if (result.data !== expectedNext) {
        throw new Error(
          `Native burn-in acknowledgement mismatch: expected ${expectedNext}, got ${result.data}`
        )
      }
      onRenderProgress?.((expectedNext / frameCount) * 100)
    }

    const inFlight: Promise<void>[] = []
    let sent = Promise.resolve()
    for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
      throwIfAborted(signal)
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, dims.width, dims.height)
      const drawn = await drawFrame(ctx, frameIndex / request.fps, dims)
      sent = Promise.all([drawn ? encoder.encode() : blank, sent]).then(
        ([png]) => send(frameIndex, png)
      )
      // A failure is thrown where the frame is awaited, not reported before.
      sent.catch(() => undefined)
      inFlight.push(sent)
      if (inFlight.length > ahead) await inFlight.shift()
    }
    await sent
    throwIfAborted(signal)

    const finish = await commands.finishBurnInExport(
      request.exportId,
      frameCount
    )
    if (finish.status === 'error') {
      throw new Error(finish.error.message)
    }
    finished = true
    return finish.data
  } finally {
    encoder?.dispose()
    signal?.removeEventListener('abort', cancelNative)
    if (!finished) {
      try {
        await commands.cancelBurnInExport(request.exportId)
      } catch {
        // Transport teardown may already have destroyed the native manager.
        // The manager's window/app lifecycle cleanup remains authoritative.
      }
    }
  }
}
