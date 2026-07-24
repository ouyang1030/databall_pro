import { describe, expect, it, vi } from 'vitest'

import type {
  Arc3dEffect,
  ArrowEffect,
  TerrainLineEffect,
  VisionConeEffect,
} from '../types'
import { arc3dTool } from './arc3dTool'
import { arrowTool } from './arrowTool'
import { ADJUSTMENT_HANDLE_RADIUS_PX } from './selectionStyle'
import { terrainLineTool } from './terrainLineTool'
import { visionConeTool } from './visionConeTool'

function drawingContext(): CanvasRenderingContext2D {
  return {
    save: vi.fn(),
    restore: vi.fn(),
    beginPath: vi.fn(),
    arc: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    strokeRect: vi.fn(),
    setLineDash: vi.fn(),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
  } as unknown as CanvasRenderingContext2D
}

const dctx = {
  dims: { width: 100, height: 100, dpr: 1 },
  currentMs: 0,
  video: null,
  source: null,
  calibration: null,
  detections: [],
}

function radii(ctx: CanvasRenderingContext2D): number[] {
  return vi.mocked(ctx.arc).mock.calls.map(call => call[2])
}

describe('compact circular adjustment handles', () => {
  it('uses three matching circles for a bendable straight arrow', () => {
    const ctx = drawingContext()
    const effect: ArrowEffect = {
      id: 'straight',
      kind: 'arrow',
      start: [0.1, 0.2],
      end: [0.8, 0.7],
      color: '#fff',
      width: 2,
    }

    arrowTool.drawSelection?.(ctx, effect, dctx, { textBboxes: new Map() })

    expect(radii(ctx)).toEqual([
      ADJUSTMENT_HANDLE_RADIUS_PX,
      ADJUSTMENT_HANDLE_RADIUS_PX,
      ADJUSTMENT_HANDLE_RADIUS_PX,
    ])
  })

  it('uses two matching circles for Dribble and Lob endpoints', () => {
    const dribbleCtx = drawingContext()
    const dribble: ArrowEffect = {
      id: 'dribble',
      kind: 'arrow',
      start: [0.1, 0.2],
      end: [0.8, 0.7],
      color: '#fff',
      width: 2,
      wavy: true,
    }
    arrowTool.drawSelection?.(dribbleCtx, dribble, dctx, {
      textBboxes: new Map(),
    })

    const lobCtx = drawingContext()
    const lob: Arc3dEffect = {
      id: 'lob',
      kind: 'arc3d',
      start: [0.1, 0.2],
      end: [0.8, 0.7],
      color: '#fff',
      arcHeightM: 5,
      shaftWidthM: 0.5,
    }
    arc3dTool.drawSelection?.(lobCtx, lob, dctx, {
      textBboxes: new Map(),
    })

    expect(radii(dribbleCtx)).toEqual([
      ADJUSTMENT_HANDLE_RADIUS_PX,
      ADJUSTMENT_HANDLE_RADIUS_PX,
    ])
    expect(radii(lobCtx)).toEqual([
      ADJUSTMENT_HANDLE_RADIUS_PX,
      ADJUSTMENT_HANDLE_RADIUS_PX,
    ])
  })

  it('uses the same circles for Terrain Line and all Vision Cone vertices', () => {
    const terrainCtx = drawingContext()
    const terrain: TerrainLineEffect = {
      id: 'terrain',
      kind: 'terrainLine',
      a: [0.1, 0.2],
      b: [0.8, 0.7],
      color: '#fff',
      width: 2,
    }
    terrainLineTool.drawSelection?.(terrainCtx, terrain, dctx, {
      textBboxes: new Map(),
    })

    const visionCtx = drawingContext()
    const vision: VisionConeEffect = {
      id: 'vision',
      kind: 'visionCone',
      apex: [0.2, 0.2],
      left: [0.4, 0.7],
      right: [0.8, 0.7],
      color: '#fff',
    }
    visionConeTool.drawSelection?.(visionCtx, vision, dctx, {
      textBboxes: new Map(),
    })

    expect(radii(terrainCtx)).toEqual([
      ADJUSTMENT_HANDLE_RADIUS_PX,
      ADJUSTMENT_HANDLE_RADIUS_PX,
    ])
    expect(radii(visionCtx)).toEqual([
      ADJUSTMENT_HANDLE_RADIUS_PX,
      ADJUSTMENT_HANDLE_RADIUS_PX,
      ADJUSTMENT_HANDLE_RADIUS_PX,
    ])
  })
})
