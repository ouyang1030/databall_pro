import { mkdir, writeFile } from '@tauri-apps/plugin-fs'
import { appDataDir, join } from '@tauri-apps/api/path'

import type { VideoOverlayDimensions } from '@/features/vfx/components/VideoOverlay'

export interface BurnInSequenceOptions {
  overlayDir: string
  durationSec: number
  fps: number
  width: number
  height: number
  drawFrame: (
    ctx: CanvasRenderingContext2D,
    timeSec: number,
    dims: VideoOverlayDimensions
  ) => void
  onProgress?: (progress: number) => void
}

export type BurnInQualityPreset = 'fast' | 'balanced' | 'highQuality'

export interface BurnInQualitySettings {
  fps: number
}

export const BURN_IN_QUALITY_SETTINGS: Record<
  BurnInQualityPreset,
  BurnInQualitySettings
> = {
  fast: { fps: 15 },
  balanced: { fps: 25 },
  highQuality: { fps: 30 },
}

export function getBurnInFrameCount(durationSec: number, fps: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return 0
  if (!Number.isFinite(fps) || fps <= 0) return 0
  return Math.max(1, Math.ceil(durationSec * fps))
}

export function formatBurnInFrameName(frameIndex: number): string {
  return `frame_${frameIndex.toString().padStart(5, '0')}.png`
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

/**
 * Render a transparent PNG image2 sequence for FFmpeg overlay input.
 *
 * Frames contain only VFX pixels; the source video remains untouched until the
 * Rust burn-in command composites this sequence with FFmpeg.
 */
export async function writeBurnInOverlaySequence({
  overlayDir,
  durationSec,
  fps,
  width,
  height,
  drawFrame,
  onProgress,
}: BurnInSequenceOptions): Promise<number> {
  const frameCount = getBurnInFrameCount(durationSec, fps)
  if (frameCount === 0) {
    throw new Error('Cannot export burn-in sequence without video metadata')
  }
  if (width <= 0 || height <= 0) {
    throw new Error('Cannot export burn-in sequence without video dimensions')
  }

  await mkdir(overlayDir, { recursive: true })

  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width)
  canvas.height = Math.round(height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 2D context is unavailable')

  const dims = { width: canvas.width, height: canvas.height, dpr: 1 }
  for (let frameIndex = 0; frameIndex < frameCount; frameIndex++) {
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, dims.width, dims.height)
    drawFrame(ctx, frameIndex / fps, dims)

    const outputPath = await join(overlayDir, formatBurnInFrameName(frameIndex))
    await writeFile(outputPath, await canvasToPngBytes(canvas))
    onProgress?.(((frameIndex + 1) / frameCount) * 100)
  }

  return frameCount
}

/**
 * Slug derived from a clip's filesystem path, suitable for use as a
 * directory-name fragment.  Strips the directory part, drops the
 * extension, and replaces any character that isn't alphanumeric /
 * underscore / hyphen with `_`.  Returns `'clip'` for inputs that
 * collapse to empty (root-only path, empty string, only-dots).
 *
 * Pure function so callers can unit-test the path math without going
 * anywhere near tauri-fs or `Date.now()`.
 */
export function burnInClipStem(clipPath: string): string {
  const base = clipPath.split(/[\\/]/).pop() ?? ''
  const stem = base.replace(/\.[^.]+$/, '').replace(/[^a-z0-9_-]+/gi, '_')
  return stem.length > 0 ? stem : 'clip'
}

/** Suggested user-facing MP4 name for a completed Databallpro VFX export. */
export function burnInDefaultOutputName(clipName: string): string {
  const base = clipName.split(/[\\/]/).pop() ?? ''
  const stem = base.replace(/\.[^.]+$/, '')
  return `${stem.length > 0 ? stem : 'clip'}_databallpro.mp4`
}

export async function makeBurnInOverlayDir(
  projectDir: string,
  clipPath: string
): Promise<string> {
  const baseDir = await appDataDir()
  return join(
    baseDir || projectDir,
    'burn-in',
    `${burnInClipStem(clipPath)}-${Date.now()}`
  )
}
