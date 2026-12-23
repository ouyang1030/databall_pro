import { describe, expect, it, vi } from 'vitest'

import type { MagnifierEffect } from '../types'
import type { DrawContext } from './types'
import { drawMagnifier } from './drawMagnifier'

describe('drawMagnifier', () => {
  it('samples only the explicit confirmed source frame', () => {
    const source = document.createElement('canvas')
    const editorVideo = document.createElement('video')
    const drawImage = vi.fn()
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      clip: vi.fn(),
      stroke: vi.fn(),
      drawImage,
    } as unknown as CanvasRenderingContext2D
    const effect: MagnifierEffect = {
      id: 'magnifier',
      kind: 'magnifier',
      center: [0.5, 0.5],
      radius: 0.1,
      zoom: 2,
      border: '#ffffff',
    }
    const dctx: DrawContext = {
      dims: { width: 1000, height: 500, dpr: 1 },
      currentMs: 1000,
      video: editorVideo,
      sourceFrame: { id: 0, image: source, width: 1920, height: 1080 },
      source: { width: 1920, height: 1080 },
      calibration: null,
      detections: [],
    }

    drawMagnifier(ctx, effect, dctx)

    expect(drawImage).toHaveBeenCalledOnce()
    expect(drawImage.mock.calls[0]?.[0]).toBe(source)
    expect(drawImage.mock.calls[0]?.[0]).not.toBe(editorVideo)
  })

  it('does not silently fall back to the editor video during export', () => {
    const drawImage = vi.fn()
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      clip: vi.fn(),
      stroke: vi.fn(),
      drawImage,
    } as unknown as CanvasRenderingContext2D

    drawMagnifier(
      ctx,
      {
        id: 'magnifier',
        kind: 'magnifier',
        center: [0.5, 0.5],
        radius: 0.1,
        zoom: 2,
        border: '#ffffff',
      },
      {
        dims: { width: 1000, height: 500, dpr: 1 },
        currentMs: 1000,
        video: document.createElement('video'),
        sourceFrame: null,
        source: null,
        calibration: null,
        detections: [],
      }
    )

    expect(drawImage).not.toHaveBeenCalled()
  })
})
