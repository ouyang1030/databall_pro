import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Tauri command/fs modules are pure side-effect surfaces in this code;
// mocking them lets the export pipeline run under jsdom without
// hitting any actual filesystem APIs.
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
  BURN_IN_QUALITY_SETTINGS,
  burnInClipStem,
  burnInDefaultOutputName,
  formatBurnInFrameName,
  getBurnInFrameCount,
  makeBurnInOverlayDir,
  writeBurnInOverlaySequence,
} from './burnInExport'

describe('getBurnInFrameCount', () => {
  it('rounds video duration up to a complete overlay frame sequence', () => {
    expect(getBurnInFrameCount(1, 25)).toBe(25)
    expect(getBurnInFrameCount(1.01, 25)).toBe(26)
    expect(getBurnInFrameCount(0.001, 25)).toBe(1)
  })

  it('rejects invalid duration or fps metadata', () => {
    expect(getBurnInFrameCount(0, 25)).toBe(0)
    expect(getBurnInFrameCount(10, 0)).toBe(0)
    expect(getBurnInFrameCount(Number.NaN, 25)).toBe(0)
    expect(getBurnInFrameCount(10, Number.NaN)).toBe(0)
    expect(getBurnInFrameCount(Number.POSITIVE_INFINITY, 25)).toBe(0)
    expect(getBurnInFrameCount(10, Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe('formatBurnInFrameName', () => {
  it('formats FFmpeg image2 frame names with five-digit padding', () => {
    expect(formatBurnInFrameName(0)).toBe('frame_00000.png')
    expect(formatBurnInFrameName(42)).toBe('frame_00042.png')
    expect(formatBurnInFrameName(12345)).toBe('frame_12345.png')
  })

  it('does not truncate names ≥ 5 digits', () => {
    expect(formatBurnInFrameName(123456)).toBe('frame_123456.png')
  })
})

describe('BURN_IN_QUALITY_SETTINGS', () => {
  it('exposes the three fps presets the UI selects from', () => {
    expect(BURN_IN_QUALITY_SETTINGS.fast.fps).toBe(15)
    expect(BURN_IN_QUALITY_SETTINGS.balanced.fps).toBe(25)
    expect(BURN_IN_QUALITY_SETTINGS.highQuality.fps).toBe(30)
  })

  it('every preset has a strictly positive fps', () => {
    for (const setting of Object.values(BURN_IN_QUALITY_SETTINGS)) {
      expect(setting.fps).toBeGreaterThan(0)
    }
  })
})

describe('burnInClipStem', () => {
  it('strips directory and extension', () => {
    expect(burnInClipStem('/foo/bar/match-1.mp4')).toBe('match-1')
    expect(burnInClipStem('C:\\videos\\clip.mov')).toBe('clip')
  })

  it('handles bare filenames without directories', () => {
    expect(burnInClipStem('match.mp4')).toBe('match')
  })

  it('replaces unsafe characters with underscore', () => {
    expect(burnInClipStem('/p/clip with spaces & punc!.mp4')).toBe(
      'clip_with_spaces_punc_'
    )
  })

  it('preserves alphanumeric, underscore, and hyphen', () => {
    expect(burnInClipStem('/p/A_b-1_2.mp4')).toBe('A_b-1_2')
  })

  it('falls back to "clip" when the result would be empty', () => {
    expect(burnInClipStem('')).toBe('clip')
    expect(burnInClipStem('/')).toBe('clip')
    expect(burnInClipStem('/path/.hidden')).toBe('clip')
  })
})

describe('burnInDefaultOutputName', () => {
  it('brands the suggested MP4 name with the databallpro suffix', () => {
    expect(burnInDefaultOutputName('match-1.mp4')).toBe(
      'match-1_databallpro.mp4'
    )
    expect(burnInDefaultOutputName('match.final.mov')).toBe(
      'match.final_databallpro.mp4'
    )
  })

  it('falls back to a usable clip name', () => {
    expect(burnInDefaultOutputName('')).toBe('clip_databallpro.mp4')
  })
})

describe('makeBurnInOverlayDir', () => {
  it('joins appDataDir, "burn-in", and a per-clip timestamped stem', async () => {
    const result = await makeBurnInOverlayDir('/project', '/clips/foo bar.mp4')
    expect(result).toMatch(/^\/mock\/appdata\/burn-in\/foo_bar-\d+$/)
  })
})

// ─── writeBurnInOverlaySequence: needs canvas mocks ─────────────────────
// jsdom implements <canvas> but not its 2D context or toBlob.  These
// minimal stubs let the export pipeline run end-to-end without pulling
// in the heavyweight `canvas` native dep.
function installCanvasPolyfill(): void {
  Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
    configurable: true,
    writable: true,
    value(type: string) {
      if (type !== '2d') return null
      // Bare-bones 2D context stub — only the calls writeBurnInOverlaySequence
      // makes (setTransform, clearRect, plus whatever drawFrame does).
      // drawFrame is supplied by the caller (test) and is usually a no-op.
      return {
        setTransform: () => undefined,
        clearRect: () => undefined,
      } as unknown as CanvasRenderingContext2D
    },
  })
  Object.defineProperty(HTMLCanvasElement.prototype, 'toBlob', {
    configurable: true,
    writable: true,
    value(callback: (blob: Blob | null) => void) {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
      // jsdom's Blob lacks `arrayBuffer()` in older versions, and
      // `canvasToPngBytes` calls it directly — return a stub that
      // exposes the underlying bytes regardless of the runtime impl.
      const stub = {
        type: 'image/png',
        arrayBuffer: () => Promise.resolve(bytes.buffer),
      } as unknown as Blob
      callback(stub)
    },
  })
}

describe('writeBurnInOverlaySequence', () => {
  beforeEach(() => {
    installCanvasPolyfill()
    vi.mocked(mkdir).mockClear()
    vi.mocked(writeFile).mockClear()
  })

  afterEach(() => {
    // Restore the missing methods so other tests see jsdom's default
    // missing-feature behaviour.
    delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>)
      .toBlob
    delete (HTMLCanvasElement.prototype as unknown as Record<string, unknown>)
      .getContext
  })

  it('writes one PNG per frame with image2-style naming', async () => {
    const drawFrame = vi.fn()
    const count = await writeBurnInOverlaySequence({
      overlayDir: '/burn-in/test',
      durationSec: 0.4, // ceil(0.4 * 10) = 4 frames
      fps: 10,
      width: 100,
      height: 50,
      drawFrame,
    })
    expect(count).toBe(4)
    expect(mkdir).toHaveBeenCalledWith('/burn-in/test', { recursive: true })
    expect(writeFile).toHaveBeenCalledTimes(4)
    // First and last frame paths should round-trip the image2 template.
    const calls = vi.mocked(writeFile).mock.calls.map(c => c[0])
    expect(calls[0]).toBe('/burn-in/test/frame_00000.png')
    expect(calls[3]).toBe('/burn-in/test/frame_00003.png')
    expect(drawFrame).toHaveBeenCalledTimes(4)
  })

  it('reports progress as a 0-100 percentage after each frame', async () => {
    const onProgress = vi.fn()
    await writeBurnInOverlaySequence({
      overlayDir: '/burn-in/p',
      durationSec: 0.2,
      fps: 10, // 2 frames
      width: 10,
      height: 10,
      drawFrame: () => undefined,
      onProgress,
    })
    expect(onProgress).toHaveBeenCalledTimes(2)
    expect(onProgress).toHaveBeenNthCalledWith(1, 50)
    expect(onProgress).toHaveBeenNthCalledWith(2, 100)
  })

  it('throws on zero-duration video metadata', async () => {
    await expect(
      writeBurnInOverlaySequence({
        overlayDir: '/burn-in/x',
        durationSec: 0,
        fps: 25,
        width: 100,
        height: 50,
        drawFrame: () => undefined,
      })
    ).rejects.toThrow(/video metadata/)
  })

  it('throws on zero-dimension viewport', async () => {
    await expect(
      writeBurnInOverlaySequence({
        overlayDir: '/burn-in/x',
        durationSec: 1,
        fps: 25,
        width: 0,
        height: 50,
        drawFrame: () => undefined,
      })
    ).rejects.toThrow(/dimensions/)
  })

  it('calls drawFrame with monotonically increasing timeSec', async () => {
    const seen: number[] = []
    await writeBurnInOverlaySequence({
      overlayDir: '/burn-in/t',
      durationSec: 0.3,
      fps: 10, // 3 frames at t = 0, 0.1, 0.2
      width: 10,
      height: 10,
      drawFrame: (_ctx, timeSec) => {
        seen.push(timeSec)
      },
    })
    expect(seen).toEqual([0, 0.1, 0.2])
  })
})
