import { commands, type BurnInExportRequest } from '@/lib/bindings'
import type { VideoOverlayDimensions } from '@/features/vfx/components/VideoOverlay'
import { getBurnInFrameCount } from '@/features/vfx/lib/burnInExport'

// Tauri serializes Vec<Vec<u8>> through JSON. Keep only one compressed frame
// in that expansion at a time; four 4K PNG byte arrays can transiently occupy
// hundreds of MB in the webview even though the native side is streaming.
const MAX_BATCH_FRAMES = 1
const MAX_BATCH_BYTES = 64 * 1024 * 1024

export interface BurnInExportControllerOptions {
  request: BurnInExportRequest
  presentationDurationSec: number
  width: number
  height: number
  drawFrame: (
    ctx: CanvasRenderingContext2D,
    presentationTimeSec: number,
    dims: VideoOverlayDimensions
  ) => void | Promise<void>
  onRenderProgress?: (progress: number) => void
  signal?: AbortSignal
}

async function canvasToPngBytes(
  canvas: HTMLCanvasElement
): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(result => {
      if (result) resolve(result)
      else reject(new Error('Failed to encode overlay frame as PNG'))
    }, 'image/png')
  })
  return new Uint8Array(await blob.arrayBuffer())
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new DOMException('Burn-in export was cancelled', 'AbortError')
  }
}

/**
 * Produce a bounded sequence of transparent overlay frames and stream each
 * awaited batch into the Rust-owned FFmpeg session.
 */
export async function runBurnInExport({
  request,
  presentationDurationSec,
  width,
  height,
  drawFrame,
  onRenderProgress,
  signal,
}: BurnInExportControllerOptions): Promise<string> {
  const frameCount = getBurnInFrameCount(presentationDurationSec, request.fps)
  if (frameCount === 0) {
    throw new Error('Cannot export burn-in stream without video metadata')
  }
  if (width <= 0 || height <= 0) {
    throw new Error('Cannot export burn-in stream without video dimensions')
  }

  let finished = false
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

    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width)
    canvas.height = Math.round(height)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas 2D context is unavailable')
    const dims = { width: canvas.width, height: canvas.height, dpr: 1 }

    let batchStart = 0
    let batchBytes = 0
    let batch: string[] = []

    const flush = async () => {
      if (batch.length === 0) return
      throwIfAborted(signal)
      const result = await commands.pushBurnInOverlayBatch(
        request.exportId,
        batchStart,
        batch
      )
      if (result.status === 'error') {
        throw new Error(result.error.message)
      }
      const expectedNext = batchStart + batch.length
      if (result.data !== expectedNext) {
        throw new Error(
          `Native burn-in acknowledgement mismatch: expected ${expectedNext}, got ${result.data}`
        )
      }
      batchStart = expectedNext
      batchBytes = 0
      batch = []
    }

    for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
      throwIfAborted(signal)
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, dims.width, dims.height)
      await drawFrame(ctx, frameIndex / request.fps, dims)
      const png = await canvasToPngBytes(canvas)

      if (
        batch.length > 0 &&
        (batch.length >= MAX_BATCH_FRAMES ||
          batchBytes + png.byteLength > MAX_BATCH_BYTES)
      ) {
        await flush()
      }
      batch.push(bytesToBase64(png))
      batchBytes += png.byteLength
      if (batch.length >= MAX_BATCH_FRAMES) {
        await flush()
      }
      onRenderProgress?.(((frameIndex + 1) / frameCount) * 100)
    }
    await flush()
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
