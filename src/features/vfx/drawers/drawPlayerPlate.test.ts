import { describe, expect, it, vi } from 'vitest'

import type { PlayerMatch } from '../lib/playerMatch'
import type { PlayerPlateEffect } from '../types'
import { drawPlayerPlate, placePlayerPlates } from './drawPlayerPlate'
import type { DrawContext } from './types'

const dims = { width: 960, height: 540, dpr: 1 }

function drawingContext() {
  const written: {
    text: string
    x: number
    y: number
    color: string
    direction: string
  }[] = []
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    font: '',
    direction: 'inherit',
    measureText: (text: string) => ({
      width: text.length * 8,
      actualBoundingBoxAscent: 10,
    }),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    fillText(text: string, x: number, y: number) {
      written.push({
        text,
        x,
        y,
        color: this.fillStyle,
        direction: this.direction,
      })
    },
    clip: vi.fn(),
    lineTo: vi.fn(),
  }
  for (const name of [
    'save',
    'restore',
    'beginPath',
    'closePath',
    'moveTo',
    'rect',
    'roundRect',
    'fillRect',
    'fill',
    'stroke',
    'arc',
    'ellipse',
    'translate',
    'scale',
  ]) {
    Object.assign(ctx, { [name]: () => undefined })
  }
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D & typeof ctx,
    written,
  }
}

const effect: PlayerPlateEffect = {
  id: 'plate',
  kind: 'playerPlate',
  teamId: 'h',
  playerId: 'p9',
  number: '9',
  name: 'Mia van Dijk',
  color: '#ef4444',
  showSpeed: true,
}

function matchWith(speedKmh: number | null): PlayerMatch {
  return {
    locate: ({ playerId }) =>
      playerId === 'gone' ? null : { feet: [0.5, 0.6], height: 0.08 },
    playerAt: () => null,
    speedKmh: () => speedKmh,
  }
}

function draw(
  plate: PlayerPlateEffect,
  speedKmh: number | null = 18.4,
  change: Partial<DrawContext> = {}
) {
  const { ctx, written } = drawingContext()
  const dctx: DrawContext = {
    dims,
    currentMs: 0,
    video: null,
    source: null,
    calibration: null,
    detections: [],
    plates: placePlayerPlates(ctx, [plate], matchWith(speedKmh), 0, dims),
    ...change,
  }
  drawPlayerPlate(ctx, plate, dctx)
  return { ctx, written, texts: written.map(({ text }) => text) }
}

describe('drawPlayerPlate', () => {
  it('writes number, name and speed in the middle of the plate', () => {
    const { written, texts } = draw(effect)

    expect(texts).toEqual(['9', 'Mia van Dijk', '18', 'km/h'])
    // Head at 280.8, plate 24 above it and 24 high, digits 10 high.
    for (const { y } of written) expect(y).toBeCloseTo(280.8 - 36 + 5)
    const xs = written.map(({ x }) => x)
    expect(xs).toEqual([...xs].sort((a, b) => a - b))
  })

  it('reads from left to right whatever the direction of the page', () => {
    for (const { direction } of draw(effect).written) {
      expect(direction).toBe('ltr')
    }
  })

  it('leaves out what the data does not have', () => {
    expect(draw({ ...effect, name: null }).texts).toEqual(['9', '18', 'km/h'])
    expect(draw({ ...effect, number: null }).texts).toEqual([
      'Mia van Dijk',
      '18',
      'km/h',
    ])
    expect(draw(effect, null).texts).toContain('–')
    expect(draw({ ...effect, showSpeed: false }).texts).toEqual([
      '9',
      'Mia van Dijk',
    ])
  })

  it('marks a sprint', () => {
    const colorOf = (speedKmh: number) =>
      draw(effect, speedKmh).written.find(({ text }) => /^\d\d$/.test(text))
        ?.color

    expect(colorOf(25)).not.toBe(colorOf(24.9))
  })

  it('draws nothing for a player who is out of the picture', () => {
    const { ctx, texts } = draw({ ...effect, playerId: 'gone' })

    expect(texts).toEqual([])
    expect(ctx.lineTo).not.toHaveBeenCalled()
  })

  it('leaves the plate to the pass above the players', () => {
    const aboveOccluders: (() => void)[] = []
    const { written } = draw(effect, 18, { aboveOccluders })

    expect(written).toEqual([])
    for (const paint of aboveOccluders) paint()
    expect(written.map(({ text }) => text)).toContain('Mia van Dijk')
  })

  it('opens step by step as it comes in', () => {
    const entering = (revealElapsedMs: number) =>
      draw(effect, 18, { revealElapsedMs, reveal: 0 })

    expect(entering(0).texts).toEqual([])
    expect(entering(2_000).texts).toContain('9')
  })
})

it('passes the line of one plate behind the others', () => {
  const { ctx } = drawingContext()
  const other = { ...effect, id: 'other', playerId: 'p4' }
  const plates = placePlayerPlates(ctx, [effect, other], matchWith(5), 0, dims)
  drawPlayerPlate(ctx, other, {
    dims,
    currentMs: 0,
    video: null,
    source: null,
    calibration: null,
    detections: [],
    plates,
  })

  expect(plates.size).toBe(2)
  expect(ctx.clip).toHaveBeenCalledWith('evenodd')
})
