import { appDataDir, join } from '@tauri-apps/api/path'
import { mkdir, writeFile } from '@tauri-apps/plugin-fs'
import { PITCH_EXPORT_HEIGHT, PITCH_EXPORT_WIDTH } from './exportRaster'

/**
 * Thrown when the caller aborts an export. Distinguishing it from a genuine
 * failure is what lets the UI stay silent about a cancellation the user asked
 * for, instead of reporting it as an error.
 */
export class PitchAnimationCancelledError extends Error {
  constructor() {
    super('Pitch animation export cancelled')
    this.name = 'PitchAnimationCancelledError'
  }
}

export interface AnimationTimeRange {
  startTime: number
  endTime: number
  duration: number
}

export interface AnimationRenderProgress {
  completed: number
  total: number
}

export interface AnimationExportProgress extends AnimationRenderProgress {
  phase: 'render' | 'encode'
}

export interface AnimationFrameSequence {
  frameDir: string
  frameCount: number
  fps: number
  timeRange: AnimationTimeRange
}

export interface AnimationFrameOptions {
  frameDir: string
  currentTime: number
  maxDuration: number
  beforeSec: number
  afterSec: number
  fps: number
  onProgress?: (progress: AnimationRenderProgress) => void
  /** Aborts the render loop between frames. */
  signal?: AbortSignal
}

/**
 * Calculates start and end timestamps clamped to valid video bounds.
 */
export function computeTimeRange(
  currentTime: number,
  maxDuration: number,
  beforeSec: number,
  afterSec: number
): AnimationTimeRange {
  const safeMax = Math.max(0, maxDuration)
  const safeCurrent = Math.max(0, Math.min(safeMax, currentTime))
  const safeBefore = Math.max(0, beforeSec)
  const safeAfter = Math.max(0, afterSec)
  const startTime = Math.max(0, safeCurrent - safeBefore)
  const endTime =
    safeMax > 0
      ? Math.min(safeMax, safeCurrent + safeAfter)
      : safeCurrent + safeAfter
  const duration = Math.max(0, endTime - startTime)

  return { startTime, endTime, duration }
}

export function getAnimationFrameCount(duration: number, fps: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0
  if (!Number.isFinite(fps) || fps <= 0) return 0
  return Math.max(1, Math.ceil(duration * fps))
}

export function formatAnimationFrameName(frameIndex: number): string {
  return `frame_${frameIndex.toString().padStart(5, '0')}.png`
}

async function canvasToPngBytes(
  canvas: HTMLCanvasElement
): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(result => {
      if (result) resolve(result)
      else reject(new Error('Failed to encode pitch animation frame'))
    }, 'image/png')
  })
  return new Uint8Array(await blob.arrayBuffer())
}

async function yieldToBrowser(): Promise<void> {
  await new Promise<void>(resolve => {
    setTimeout(resolve, 0)
  })
}

export async function makePitchAnimationFrameDir(): Promise<string> {
  const baseDir = await appDataDir()
  const unique =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return join(baseDir, 'pitch-animation', unique)
}

/**
 * Render and persist one frame at a time. No RGBA frame array is retained:
 * peak memory is bounded by the current Konva canvas and encoded PNG.
 *
 * A full-length export is hundreds of frames of synchronous scene rendering, so
 * `options.signal` is checked once per frame: the loop is the only place long
 * enough to be worth interrupting.
 */
export async function writePitchAnimationFrames(
  renderFrameAtTime: (
    time: number
  ) => Promise<HTMLCanvasElement | null> | HTMLCanvasElement | null,
  options: AnimationFrameOptions
): Promise<AnimationFrameSequence> {
  const {
    currentTime,
    maxDuration,
    beforeSec,
    afterSec,
    fps,
    onProgress,
    signal,
  } = options
  const timeRange = computeTimeRange(
    currentTime,
    maxDuration,
    beforeSec,
    afterSec
  )
  const frameCount = getAnimationFrameCount(timeRange.duration, fps)
  if (frameCount === 0) {
    throw new Error('Cannot export pitch animation without a valid time range')
  }

  const { frameDir } = options
  await mkdir(frameDir, { recursive: true })

  for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
    if (signal?.aborted) {
      throw new PitchAnimationCancelledError()
    }
    const targetTime = Math.min(
      timeRange.endTime,
      timeRange.startTime + frameIndex / fps
    )
    const canvas = await renderFrameAtTime(targetTime)
    if (signal?.aborted) {
      throw new PitchAnimationCancelledError()
    }
    if (!canvas) {
      throw new Error(`Failed to render pitch animation frame ${frameIndex}`)
    }
    if (
      canvas.width !== PITCH_EXPORT_WIDTH ||
      canvas.height !== PITCH_EXPORT_HEIGHT
    ) {
      throw new Error(
        `Unexpected pitch frame size ${canvas.width}x${canvas.height}`
      )
    }

    const outputPath = await join(
      frameDir,
      formatAnimationFrameName(frameIndex)
    )
    await writeFile(outputPath, await canvasToPngBytes(canvas))
    const completed = frameIndex + 1
    if (completed === frameCount || completed % 5 === 0) {
      onProgress?.({ completed, total: frameCount })
    }

    // Explicitly let React paint progress and handle window events during long
    // exports. PNG encoding and IPC already yield, but this guarantees a
    // rendering opportunity even when a platform resolves them immediately.
    // A timer is used instead of requestAnimationFrame so an export can still
    // progress while the app is obscured or minimized.
    if (completed % 2 === 0) {
      await yieldToBrowser()
    }
  }

  return { frameDir, frameCount, fps, timeRange }
}
