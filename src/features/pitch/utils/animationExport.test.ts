import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tauri-apps/plugin-fs', () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
  writeFile: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: vi.fn().mockResolvedValue('/mock/appdata'),
  join: vi.fn((...parts: string[]) => Promise.resolve(parts.join('/'))),
}))

import { mkdir, writeFile } from '@tauri-apps/plugin-fs'
import {
  computeTimeRange,
  formatAnimationFrameName,
  getAnimationFrameCount,
  PITCH_ANIMATION_HEIGHT,
  PITCH_ANIMATION_WIDTH,
  writePitchAnimationFrames,
} from './animationExport'

function makeCanvas(): HTMLCanvasElement {
  return {
    width: PITCH_ANIMATION_WIDTH,
    height: PITCH_ANIMATION_HEIGHT,
    toBlob(callback: BlobCallback) {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
      callback({
        arrayBuffer: () => Promise.resolve(bytes.buffer),
      } as unknown as Blob)
    },
  } as HTMLCanvasElement
}

describe('animationExport utility', () => {
  beforeEach(() => {
    vi.mocked(mkdir).mockClear()
    vi.mocked(writeFile).mockClear()
  })

  describe('computeTimeRange', () => {
    it('computes symmetric time range around currentTime', () => {
      const range = computeTimeRange(10, 60, 3, 3)
      expect(range).toEqual({ startTime: 7, endTime: 13, duration: 6 })
    })

    it('clamps the range to video bounds', () => {
      expect(computeTimeRange(1, 60, 3, 3)).toEqual({
        startTime: 0,
        endTime: 4,
        duration: 4,
      })
      expect(computeTimeRange(59, 60, 3, 3)).toEqual({
        startTime: 56,
        endTime: 60,
        duration: 4,
      })
    })

    it('normalizes negative before/after values', () => {
      expect(computeTimeRange(10, 60, -2, -1)).toEqual({
        startTime: 10,
        endTime: 10,
        duration: 0,
      })
    })
  })

  describe('frame sequence helpers', () => {
    it('rounds duration up to a complete frame sequence', () => {
      expect(getAnimationFrameCount(1, 20)).toBe(20)
      expect(getAnimationFrameCount(1.01, 20)).toBe(21)
      expect(getAnimationFrameCount(0, 20)).toBe(0)
    })

    it('uses FFmpeg image2-compatible frame names', () => {
      expect(formatAnimationFrameName(0)).toBe('frame_00000.png')
      expect(formatAnimationFrameName(42)).toBe('frame_00042.png')
    })
  })

  describe('writePitchAnimationFrames', () => {
    it('writes one fixed-size PNG at a time and reports progress', async () => {
      const renderFrame = vi.fn(() => makeCanvas())
      const onProgress = vi.fn()

      const result = await writePitchAnimationFrames(renderFrame, {
        frameDir: '/mock/appdata/pitch-animation/test',
        currentTime: 5,
        maxDuration: 20,
        beforeSec: 0.1,
        afterSec: 0.1,
        fps: 10,
        onProgress,
      })

      expect(result.frameCount).toBe(2)
      expect(result.frameDir).toMatch(/^\/mock\/appdata\/pitch-animation\/test/)
      expect(mkdir).toHaveBeenCalledWith(result.frameDir, { recursive: true })
      expect(writeFile).toHaveBeenCalledTimes(2)
      expect(renderFrame).toHaveBeenNthCalledWith(1, 4.9)
      expect(renderFrame).toHaveBeenNthCalledWith(2, 5)
      expect(onProgress).toHaveBeenLastCalledWith({ completed: 2, total: 2 })
    })

    it('rejects a canvas that violates the fixed export dimensions', async () => {
      const canvas = makeCanvas()
      canvas.width = 100

      await expect(
        writePitchAnimationFrames(() => canvas, {
          frameDir: '/mock/appdata/pitch-animation/invalid-size',
          currentTime: 5,
          maxDuration: 20,
          beforeSec: 0.1,
          afterSec: 0.1,
          fps: 10,
        })
      ).rejects.toThrow(/Unexpected pitch frame size/)
    })
  })
})
