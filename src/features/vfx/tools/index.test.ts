import { describe, expect, it } from 'vitest'

import { TOOLS, toolFor } from './index'
import type { VfxEffect } from '../types'

/** All effect kinds the codebase claims to support.  If a new kind
 *  is added without updating the registry, this list won't match
 *  Object.keys(TOOLS) and the completeness test will fail. */
const EXPECTED_KINDS: readonly VfxEffect['kind'][] = [
  'arrow',
  'arrow3d',
  'arc3d',
  'carpetRect',
  'manMark',
  'linkedRings',
  'formationArea',
  'freeForm',
  'timer',
  'terrainLine',
  'visionCone',
  'magnifier',
  'movePlayer',
  'spotlight',
  'text',
  'zone',
]

describe('TOOLS registry', () => {
  it('lists exactly the same set of kinds as VfxEffect', () => {
    const registryKinds = Object.keys(TOOLS).sort()
    expect(registryKinds).toEqual([...EXPECTED_KINDS].sort())
  })

  it('every descriptor reports its own kind as the registry key', () => {
    for (const key of Object.keys(TOOLS) as VfxEffect['kind'][]) {
      expect(TOOLS[key].kind).toBe(key)
    }
  })

  it('every descriptor has a draw function', () => {
    for (const key of Object.keys(TOOLS) as VfxEffect['kind'][]) {
      expect(typeof TOOLS[key].draw).toBe('function')
    }
  })

  it('every descriptor has a hitTest function', () => {
    for (const key of Object.keys(TOOLS) as VfxEffect['kind'][]) {
      expect(typeof TOOLS[key].hitTest).toBe('function')
    }
  })

  it('every descriptor exposes icon + i18n key + category', () => {
    for (const key of Object.keys(TOOLS) as VfxEffect['kind'][]) {
      const d = TOOLS[key]
      expect(d.icon).toBeDefined()
      expect(d.i18nKey).toMatch(/^telestration\.vfx\./)
      expect(['basic', 'common', 'tactics']).toContain(d.category)
    }
  })

  it('groups the merged Shapes and Analysis tools under Tactics', () => {
    const tacticsKinds: readonly VfxEffect['kind'][] = [
      'carpetRect',
      'zone',
      'formationArea',
      'manMark',
      'movePlayer',
      'visionCone',
      'terrainLine',
      'text',
      'timer',
    ]

    for (const kind of tacticsKinds) {
      expect(TOOLS[kind].category).toBe('tactics')
    }
  })

  it('toolFor narrows the descriptor type to the input effect kind', () => {
    const effect: VfxEffect = {
      id: 'a',
      kind: 'arrow',
      start: [0, 0],
      end: [1, 1],
      color: '#fff',
      width: 3,
    }
    const t = toolFor(effect)
    expect(t.kind).toBe('arrow')
  })
})
