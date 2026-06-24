import { beforeEach, describe, expect, it } from 'vitest'

import { colorWithAlpha, useVfxStore } from './vfxStore'
import type { ArrowEffect, LineEffect, ZoneEffect } from '../types'

// Re-init the store between tests — Zustand keeps a single global instance.
function resetStore() {
  useVfxStore.setState({
    effects: [],
    selectedTool: 'none',
    selectedEffectId: null,
    preview: null,
    zoneDraft: null,
    past: [],
    future: [],
    defaults: {
      color: '#facc15',
      arrow: { width: 3, style: 'straight' },
      text: { fontSize: 18 },
      zone: { fillAlpha: 0.25 },
      magnifier: { radius: 0.12, zoom: 2 },
      arrow3d: { shaftWidthM: 0.6 },
    },
  })
}

function arrow(id: string): ArrowEffect {
  return {
    id,
    kind: 'arrow',
    start: [0, 0],
    end: [1, 1],
    color: '#fff',
    width: 3,
  }
}

beforeEach(resetStore)

describe('vfxStore — undo / redo', () => {
  it('starts with empty history (no undo, no redo)', () => {
    const s = useVfxStore.getState()
    expect(s.past).toEqual([])
    expect(s.future).toEqual([])
  })

  it('addEffect pushes the prior state onto past and clears future', () => {
    const { addEffect } = useVfxStore.getState()
    addEffect(arrow('a'))
    addEffect(arrow('b'))
    const s = useVfxStore.getState()
    expect(s.effects.map(e => e.id)).toEqual(['a', 'b'])
    expect(s.past).toHaveLength(2)
    expect(s.past[0]!.effects).toEqual([])
    expect(s.past[1]!.effects.map(e => e.id)).toEqual(['a'])
    expect(s.future).toEqual([])
  })

  it('undo reverts to the previous snapshot and stashes current onto future', () => {
    const { addEffect, undo } = useVfxStore.getState()
    addEffect(arrow('a'))
    addEffect(arrow('b'))
    undo()
    const s = useVfxStore.getState()
    expect(s.effects.map(e => e.id)).toEqual(['a'])
    expect(s.future).toHaveLength(1)
    expect(s.future[0]!.effects.map(e => e.id)).toEqual(['a', 'b'])
  })

  it('redo replays the most recent undone snapshot', () => {
    const { addEffect, undo, redo } = useVfxStore.getState()
    addEffect(arrow('a'))
    addEffect(arrow('b'))
    undo()
    redo()
    const s = useVfxStore.getState()
    expect(s.effects.map(e => e.id)).toEqual(['a', 'b'])
    expect(s.future).toEqual([])
  })

  it('a new action after undo wipes the future (no branching)', () => {
    const { addEffect, undo } = useVfxStore.getState()
    addEffect(arrow('a'))
    addEffect(arrow('b'))
    undo() // back to [a]; future = [[a,b]]
    useVfxStore.getState().addEffect(arrow('c')) // branch
    const s = useVfxStore.getState()
    expect(s.effects.map(e => e.id)).toEqual(['a', 'c'])
    expect(s.future).toEqual([])
  })

  it('undo on empty history is a no-op', () => {
    const before = useVfxStore.getState()
    useVfxStore.getState().undo()
    const after = useVfxStore.getState()
    expect(after.effects).toEqual(before.effects)
    expect(after.past).toEqual(before.past)
    expect(after.future).toEqual(before.future)
  })

  it('redo on empty future is a no-op', () => {
    const before = useVfxStore.getState()
    useVfxStore.getState().redo()
    const after = useVfxStore.getState()
    expect(after.effects).toEqual(before.effects)
    expect(after.future).toEqual(before.future)
  })

  it('removeEffect is historised and clears selection of the deleted effect', () => {
    const { addEffect, selectEffect, removeEffect, undo } =
      useVfxStore.getState()
    addEffect(arrow('a'))
    selectEffect('a')
    removeEffect('a')
    expect(useVfxStore.getState().selectedEffectId).toBeNull()
    undo()
    expect(useVfxStore.getState().effects.map(e => e.id)).toEqual(['a'])
  })

  it('clearAll snapshots so it can be undone', () => {
    const { addEffect, clearAll, undo } = useVfxStore.getState()
    addEffect(arrow('a'))
    addEffect(arrow('b'))
    clearAll()
    expect(useVfxStore.getState().effects).toEqual([])
    undo()
    expect(useVfxStore.getState().effects.map(e => e.id)).toEqual(['a', 'b'])
  })

  it('setEffects wipes history (clip-switch behaviour)', () => {
    const { addEffect, setEffects } = useVfxStore.getState()
    addEffect(arrow('a'))
    addEffect(arrow('b'))
    setEffects([])
    const s = useVfxStore.getState()
    expect(s.past).toEqual([])
    expect(s.future).toEqual([])
    expect(s.selectedEffectId).toBeNull()
  })

  it('updateEffect is NOT historised (slider drags would otherwise spam undo)', () => {
    const { addEffect, updateEffect } = useVfxStore.getState()
    addEffect(arrow('a'))
    const pastLen = useVfxStore.getState().past.length
    updateEffect<'arrow'>('a', { width: 99 })
    expect(useVfxStore.getState().past).toHaveLength(pastLen) // unchanged
    expect((useVfxStore.getState().effects[0] as ArrowEffect).width).toBe(99)
  })
})

describe('vfxStore — tool semantics', () => {
  it('setTool drops selection when leaving select mode', () => {
    useVfxStore.getState().selectEffect('a')
    useVfxStore.getState().setTool('select')
    useVfxStore.setState({ selectedEffectId: 'a' }) // simulate select while in mode
    useVfxStore.getState().setTool('arrow')
    expect(useVfxStore.getState().selectedEffectId).toBeNull()
  })

  it('setTool clears zoneDraft when leaving zone mode', () => {
    useVfxStore.getState().setTool('zone')
    useVfxStore.getState().startZone()
    useVfxStore.getState().addZonePoint([0.1, 0.1])
    expect(useVfxStore.getState().zoneDraft).not.toBeNull()
    useVfxStore.getState().setTool('none')
    expect(useVfxStore.getState().zoneDraft).toBeNull()
  })

  it('commitZone refuses to commit a polygon with < 3 points', () => {
    const { startZone, addZonePoint, commitZone } = useVfxStore.getState()
    startZone()
    addZonePoint([0, 0])
    addZonePoint([1, 0])
    commitZone()
    expect(useVfxStore.getState().effects).toHaveLength(0)
    expect(useVfxStore.getState().zoneDraft).not.toBeNull()
  })

  it('commitZone produces a ZoneEffect with current default colour + clears draft', () => {
    const { startZone, addZonePoint, commitZone } = useVfxStore.getState()
    startZone()
    addZonePoint([0, 0])
    addZonePoint([1, 0])
    addZonePoint([1, 1])
    commitZone()
    const s = useVfxStore.getState()
    expect(s.zoneDraft).toBeNull()
    expect(s.effects).toHaveLength(1)
    const z = s.effects[0] as ZoneEffect
    expect(z.kind).toBe('zone')
    expect(z.points).toHaveLength(3)
  })
})

describe('vfxStore — defaults', () => {
  it('setDefaultZoneFillAlpha clamps to [0, 1]', () => {
    useVfxStore.getState().setDefaultZoneFillAlpha(-0.5)
    expect(useVfxStore.getState().defaults.zone.fillAlpha).toBe(0)
    useVfxStore.getState().setDefaultZoneFillAlpha(2)
    expect(useVfxStore.getState().defaults.zone.fillAlpha).toBe(1)
    useVfxStore.getState().setDefaultZoneFillAlpha(0.42)
    expect(useVfxStore.getState().defaults.zone.fillAlpha).toBeCloseTo(0.42)
  })
})

describe('colorWithAlpha', () => {
  it('converts a #rrggbb literal to rgba()', () => {
    expect(colorWithAlpha('#facc15', 0.5)).toBe('rgba(250, 204, 21, 0.5)')
  })

  it('returns the input unchanged when not a hex literal', () => {
    expect(colorWithAlpha('rgba(0,0,0,1)', 0.5)).toBe('rgba(0,0,0,1)')
    expect(colorWithAlpha('red', 0.5)).toBe('red')
  })

  it('expands 3-digit hex shorthand to the full rgba form', () => {
    // Was rejected by the old store-local impl; the consolidated
    // hexColor.ts version handles both shapes.
    expect(colorWithAlpha('#fff', 0.5)).toBe('rgba(255, 255, 255, 0.5)')
  })
})

// Reference shows LineEffect compiles against the store's effect union.
// Keeps the file connected to the actual schema if the union ever drifts.
const _typeProbe: LineEffect = {
  id: '_',
  kind: 'line',
  start: [0, 0],
  end: [1, 1],
  color: '#fff',
  width: 2,
}
void _typeProbe
