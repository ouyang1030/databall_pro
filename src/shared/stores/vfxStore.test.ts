import { beforeEach, describe, expect, it } from 'vitest'

import {
  colorWithAlpha,
  DEFAULT_AFTER_HOLD_MS,
  makeArrowFromPreview,
  useVfxStore,
} from './vfxStore'
import { isDynamicEffect } from '@/features/vfx/lib/effectClassify'
import { ENTER_STAGGER_MS } from '@/features/vfx/lib/enterAnimation'
import type {
  Arc3dEffect,
  ArrowEffect,
  FormationAreaEffect,
  TextEffect,
  TimerEffect,
  ZoneEffect,
} from '@/features/vfx/types'

// Re-init the store between tests — Zustand keeps a single global instance.
function resetStore() {
  useVfxStore.setState({
    effects: [],
    holds: [],
    activeArrowShape: 'straight',
    selectedTool: 'none',
    selectedEffectId: null,
    preview: null,
    zoneDraft: null,
    past: [],
    future: [],
    gestureSnapshot: null,
    defaults: {
      color: '#facc15',
      straight: {
        color: '#facc15',
        width: 4,
        head: 'single',
        dashed: false,
        shine: null,
        showDistance: false,
      },
      dribble: {
        color: '#facc15',
        width: 2,
        head: 'single',
        dashed: false,
        shine: null,
        showDistance: false,
      },
      lob: {
        color: '#facc15',
        width: 4,
        head: 'single',
        dashed: false,
        shine: null,
        showDistance: false,
      },
      freeForm: { color: '#facc15', width: 4 },
      timer: { color: '#facc15', fontSize: 24 },
      text: { color: '#facc15', fontSize: 24 },
      zone: {
        color: '#facc15',
        fillStyle: 'solid',
        strokeColor: '#ef4444',
        shineColor: '#ffffff',
        showDistance: false,
        showArea: false,
      },
      magnifier: { color: '#facc15', radius: 0.12, zoom: 2 },
      arrow3d: { shaftWidthM: 0.6 },
      arc3d: { arcHeightM: 5 },
      formationArea: {
        color: '#ef4444',
        ringStyle: 'rise-shadow',
        showDistance: false,
      },
      terrainLine: { color: '#ef4444', width: 2 },
      visionCone: { color: '#ef4444' },
      spotlight: {
        variant: 'ring',
        radiusM: 1.5,
        color: { ring: '#ef4444', beam: '#ef4444' },
        ringStyle: { ring: 'rise-shadow', beam: 'rise-shadow' },
        trailEnabled: { ring: false, beam: false },
        trailDurationMs: 3000,
      },
      linkedRings: {
        color: '#ef4444',
        ringStyle: 'rise-shadow',
        radiusM: 1.5,
        showDistance: false,
      },
      manMark: { ringStyle: 'rise-shadow', showDistance: false },
      playerPlate: {
        homeColor: '#ef4444',
        awayColor: '#3b82f6',
        showSpeed: true,
      },
      defaultHoldMs: 5000,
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

  it('a discrete updateEffect is undoable', () => {
    const { addEffect, updateEffect, undo } = useVfxStore.getState()
    addEffect(arrow('a'))
    updateEffect<'arrow'>('a', { width: 99 })
    expect((useVfxStore.getState().effects[0] as ArrowEffect).width).toBe(99)
    undo()
    expect((useVfxStore.getState().effects[0] as ArrowEffect).width).toBe(3)
  })

  it('commits many gesture updates as one undo entry', () => {
    const store = useVfxStore.getState()
    store.addEffect(arrow('a'))
    const historyBefore = useVfxStore.getState().past.length
    useVfxStore.getState().beginGesture()
    useVfxStore.getState().updateEffect<'arrow'>('a', { width: 4 })
    useVfxStore.getState().updateEffect<'arrow'>('a', { width: 8 })
    useVfxStore.getState().moveEffectBy('a', 0.1, 0.2)
    useVfxStore.getState().commitGesture()

    expect(useVfxStore.getState().past).toHaveLength(historyBefore + 1)
    useVfxStore.getState().undo()
    expect(useVfxStore.getState().effects[0]).toEqual(arrow('a'))
  })

  it('rolls back a cancelled gesture without adding history', () => {
    useVfxStore.getState().addEffect(arrow('a'))
    const historyBefore = useVfxStore.getState().past.length
    useVfxStore.getState().beginGesture()
    useVfxStore.getState().moveEffectBy('a', 0.3, 0.2)
    useVfxStore.getState().cancelGesture()

    expect(useVfxStore.getState().effects[0]).toEqual(arrow('a'))
    expect(useVfxStore.getState().past).toHaveLength(historyBefore)
  })

  it('undoes and redoes a whole-effect move as one gesture transaction', () => {
    // Inside the frame, so the drag is not clamped at an edge.
    const movable: ArrowEffect = { ...arrow('move'), end: [0.6, 0.6] }
    useVfxStore.getState().addEffect(movable)
    const historyBefore = useVfxStore.getState().past.length
    useVfxStore.getState().beginGesture()
    useVfxStore.getState().moveEffectBy('move', 0.1, 0.05)
    useVfxStore.getState().moveEffectBy('move', 0.05, 0.05)
    useVfxStore.getState().commitGesture()

    expect(useVfxStore.getState().past).toHaveLength(historyBefore + 1)
    let moved = (useVfxStore.getState().effects[0] as ArrowEffect).start
    expect(moved[0]).toBeCloseTo(0.15)
    expect(moved[1]).toBeCloseTo(0.1)
    useVfxStore.getState().undo()
    expect(useVfxStore.getState().effects[0]).toEqual(movable)
    useVfxStore.getState().redo()
    moved = (useVfxStore.getState().effects[0] as ArrowEffect).start
    expect(moved[0]).toBeCloseTo(0.15)
    expect(moved[1]).toBeCloseTo(0.1)
  })

  it('undoes an endpoint drag without retaining intermediate endpoints', () => {
    useVfxStore.getState().addEffect(arrow('endpoint'))
    useVfxStore.getState().beginGesture()
    useVfxStore
      .getState()
      .updateEffect<'arrow'>('endpoint', { end: [0.8, 0.7] })
    useVfxStore
      .getState()
      .updateEffect<'arrow'>('endpoint', { end: [0.6, 0.4] })
    useVfxStore.getState().commitGesture()

    useVfxStore.getState().undo()
    expect((useVfxStore.getState().effects[0] as ArrowEffect).end).toEqual([
      1, 1,
    ])
    useVfxStore.getState().redo()
    expect((useVfxStore.getState().effects[0] as ArrowEffect).end).toEqual([
      0.6, 0.4,
    ])
  })

  it('undoes an arc-height drag as one gesture transaction', () => {
    const arc: Arc3dEffect = {
      id: 'arc',
      kind: 'arc3d',
      start: [0.2, 0.8],
      end: [0.8, 0.4],
      color: '#fff',
      arcHeightM: 5,
      shaftWidthM: 0.6,
    }
    useVfxStore.getState().addEffect(arc)
    useVfxStore.getState().beginGesture()
    useVfxStore.getState().updateEffect<'arc3d'>('arc', { arcHeightM: 7 })
    useVfxStore.getState().updateEffect<'arc3d'>('arc', { arcHeightM: 9 })
    useVfxStore.getState().commitGesture()

    useVfxStore.getState().undo()
    expect((useVfxStore.getState().effects[0] as Arc3dEffect).arcHeightM).toBe(
      5
    )
    useVfxStore.getState().redo()
    expect((useVfxStore.getState().effects[0] as Arc3dEffect).arcHeightM).toBe(
      9
    )
  })

  it('undoes and redoes a Timer property edit', () => {
    const timer: TimerEffect = {
      id: 'timer',
      kind: 'timer',
      pos: [0.2, 0.3],
      color: '#fff',
      fontSize: 24,
      segments: [{ startMs: 1000 }],
    }
    useVfxStore.getState().addEffect(timer)
    useVfxStore.getState().updateEffect<'timer'>('timer', { fontSize: 18 })

    useVfxStore.getState().undo()
    expect((useVfxStore.getState().effects[0] as TimerEffect).fontSize).toBe(24)
    useVfxStore.getState().redo()
    expect((useVfxStore.getState().effects[0] as TimerEffect).fontSize).toBe(18)
  })

  it('undoes track binding together with its timeline and hold changes', () => {
    useVfxStore.getState().addEffect(arrow('tracked'), { holdAtMs: 1000 })
    expect(useVfxStore.getState().holds).toHaveLength(1)

    useVfxStore.getState().bindEffectToTrack('tracked', 7, 2500)
    let effect = useVfxStore.getState().effects[0] as ArrowEffect
    expect(effect).toMatchObject({ trackId: 7, startMs: 2500 })
    expect(effect.holdId).toBeUndefined()
    expect(useVfxStore.getState().holds).toHaveLength(0)

    useVfxStore.getState().undo()
    effect = useVfxStore.getState().effects[0] as ArrowEffect
    expect(effect.trackId).toBeUndefined()
    expect(effect.holdId).toBeDefined()
    expect(useVfxStore.getState().holds).toHaveLength(1)
    useVfxStore.getState().redo()
    expect(useVfxStore.getState().effects[0]).toMatchObject({
      trackId: 7,
      startMs: 2500,
    })
    expect(useVfxStore.getState().holds).toHaveLength(0)
  })
})

describe('vfxStore — follow start frame', () => {
  it('bindEffectToTrack starts the follow on the bound frame, not the clip', () => {
    const { addEffect, bindEffectToTrack } = useVfxStore.getState()
    addEffect(arrow('a'))
    bindEffectToTrack('a', 7, 4200)
    const bound = useVfxStore.getState().effects[0]!
    expect(bound.trackId).toBe(7)
    expect(bound.startMs).toBe(4200)
  })

  it('bindEffectToTrack keeps an existing startMs', () => {
    const { addEffect, bindEffectToTrack } = useVfxStore.getState()
    addEffect({ ...arrow('a'), startMs: 1000 })
    bindEffectToTrack('a', 7, 4200)
    expect(useVfxStore.getState().effects[0]!.startMs).toBe(1000)
  })

  it('starts a follow anew when it is bound outside the time it had', () => {
    const { addEffect, bindEffectToTrack } = useVfxStore.getState()
    addEffect({ ...arrow('over'), startMs: 1000, endMs: 3000 })
    addEffect({ ...arrow('not-yet'), startMs: 9000 })
    addEffect({ ...arrow('running'), startMs: 1000, endMs: 6000 })
    for (const id of ['over', 'not-yet', 'running']) {
      bindEffectToTrack(id, 7, 4200)
    }
    const [over, notYet, running] = useVfxStore.getState().effects
    expect([over?.startMs, over?.endMs]).toEqual([4200, undefined])
    expect([notYet?.startMs, notYet?.endMs]).toEqual([4200, undefined])
    expect([running?.startMs, running?.endMs]).toEqual([1000, 6000])
  })

  it('addEffect stamps the paused frame on an already-bound effect', () => {
    useVfxStore
      .getState()
      .addEffect({ ...arrow('a'), trackId: 3 }, { holdAtMs: 2500 })
    const added = useVfxStore.getState().effects[0]!
    // Track-bound effects never join a hold, but they do inherit its frame as
    // their start so they don't follow from the top of the clip.
    expect(added.holdId).toBeUndefined()
    expect(added.startMs).toBe(2500)
  })

  it('keeps inherently dynamic man marking off a freeze hold', () => {
    useVfxStore.getState().addEffect(
      {
        id: 'mm',
        kind: 'manMark',
        defenderTrackId: 3,
        attackerTrackId: 8,
        ringStyle: 'rise-shadow',
        showDistance: true,
      },
      { holdAtMs: 2500 }
    )
    const added = useVfxStore.getState().effects[0]!
    expect(added.holdId).toBeUndefined()
    expect(added.startMs).toBe(2500)
    expect(useVfxStore.getState().holds).toHaveLength(0)
  })

  it('places a static Man Marking snapshot in a hold and toggles both tracks', () => {
    useVfxStore.getState().addEffect(
      {
        id: 'mm-static',
        kind: 'manMark',
        defenderTrackId: 3,
        attackerTrackId: 8,
        tracking: false,
        defenderCenter: [0.2, 0.8],
        attackerCenter: [0.6, 0.75],
        ringStyle: 'rise-shadow',
      },
      { holdAtMs: 2500 }
    )
    let effect = useVfxStore.getState().effects[0]!
    expect(effect.holdId).toBeDefined()
    expect(isDynamicEffect(effect)).toBe(false)
    expect(useVfxStore.getState().holds).toHaveLength(1)

    useVfxStore.getState().setManMarkTracking(
      'mm-static',
      true,
      {
        defenderCenter: [0.2, 0.8],
        attackerCenter: [0.6, 0.75],
      },
      2500
    )
    effect = useVfxStore.getState().effects[0]!
    expect(isDynamicEffect(effect)).toBe(true)
    expect(effect.holdId).toBeUndefined()
    expect(effect.startMs).toBe(2500)
    expect(useVfxStore.getState().holds).toHaveLength(0)

    useVfxStore.getState().setManMarkTracking(
      'mm-static',
      false,
      {
        defenderCenter: [0.25, 0.82],
        attackerCenter: [0.65, 0.77],
      },
      4000
    )
    effect = useVfxStore.getState().effects[0]!
    expect(isDynamicEffect(effect)).toBe(false)
    expect(effect.holdId).toBeDefined()
    expect(effect.startMs).toBeUndefined()
    expect(useVfxStore.getState().holds[0]?.sourceMs).toBe(4000)
  })
})

describe('vfxStore — linked-ring chains', () => {
  /** Click out a two-node chain, optionally pinning the first node. */
  function drawChain(trackId?: number) {
    const store = useVfxStore.getState()
    store.startLinkedRings()
    store.addLinkedRingNode(
      trackId === undefined
        ? { center: [0.2, 0.2] }
        : { center: [0.2, 0.2], trackId }
    )
    store.addLinkedRingNode({ center: [0.6, 0.6] })
  }

  it('committing selects the new chain so its action bar appears', () => {
    drawChain()
    useVfxStore.getState().commitLinkedRings({ holdAtMs: 2000 })
    const s = useVfxStore.getState()
    expect(s.selectedTool).toBe('select')
    expect(s.selectedEffectId).toBe(s.effects[0]!.id)
  })

  it('copies the Linked Rings visual defaults into the committed effect', () => {
    useVfxStore.getState().setLinkedRingsDefault({
      color: '#3b82f6',
      showDistance: true,
    })
    drawChain()
    useVfxStore.getState().commitLinkedRings({ holdAtMs: 2000 })
    expect(useVfxStore.getState().effects[0]).toMatchObject({
      kind: 'linkedRings',
      color: '#3b82f6',
      ringStyle: 'rise-shadow',
      showDistance: true,
    })
  })

  it('copies the Formation Area visual defaults into the committed effect', () => {
    useVfxStore.getState().setFormationDefault({
      color: '#22c55e',
      showDistance: true,
    })
    drawChain()
    useVfxStore.getState().addLinkedRingNode({ center: [0.8, 0.3] })
    useVfxStore.getState().commitFormationArea({ holdAtMs: 2000 })
    expect(useVfxStore.getState().effects[0]).toMatchObject({
      kind: 'formationArea',
      color: '#22c55e',
      ringStyle: 'rise-shadow',
      showDistance: true,
    })
  })

  it('a static chain still joins the paused frame’s freeze hold', () => {
    drawChain()
    useVfxStore.getState().commitLinkedRings({ holdAtMs: 2000 })
    const effect = useVfxStore.getState().effects[0]!
    expect(effect.holdId).toBeDefined()
    expect(effect.startMs).toBeUndefined()
  })

  it('a chain with a pinned node skips the hold and starts on that frame', () => {
    drawChain(5)
    useVfxStore.getState().commitLinkedRings({ holdAtMs: 2000 })
    const effect = useVfxStore.getState().effects[0]!
    expect(effect.holdId).toBeUndefined()
    expect(effect.startMs).toBe(2000)
    expect(useVfxStore.getState().holds).toHaveLength(0)
  })

  it('setChainNodeTracks pins nodes and promotes the chain off its hold', () => {
    drawChain()
    useVfxStore.getState().commitLinkedRings({ holdAtMs: 2000 })
    const id = useVfxStore.getState().effects[0]!.id
    useVfxStore
      .getState()
      .setChainNodeTracks(
        id,
        [{ center: [0.3, 0.3], trackId: 9 }, { center: [0.6, 0.6] }],
        7000
      )
    const effect = useVfxStore.getState().effects[0]!
    expect(effect.kind).toBe('linkedRings')
    expect(isDynamicEffect(effect)).toBe(true)
    expect(effect.holdId).toBeUndefined()
    expect(effect.startMs).toBe(7000)
  })

  it('clearing every pin leaves the chain static at the given centres', () => {
    drawChain(5)
    useVfxStore.getState().commitLinkedRings({ holdAtMs: 2000 })
    const id = useVfxStore.getState().effects[0]!.id
    useVfxStore
      .getState()
      .setChainNodeTracks(id, [{ center: [0.4, 0.4] }, { center: [0.6, 0.6] }])
    const effect = useVfxStore.getState().effects[0]!
    expect(isDynamicEffect(effect)).toBe(false)
    expect(effect.kind === 'linkedRings' && effect.nodes[0]).toEqual({
      center: [0.4, 0.4],
    })
  })
})

describe('vfxStore — orphaned freeze holds', () => {
  it('binding a follow drops the freeze hold it leaves behind', () => {
    const { addEffect, bindEffectToTrack } = useVfxStore.getState()
    addEffect(arrow('a'), { holdAtMs: 2000 })
    expect(useVfxStore.getState().holds).toHaveLength(1)
    bindEffectToTrack('a', 4, 2000)
    expect(useVfxStore.getState().holds).toEqual([])
  })

  it('keeps a hold that still has another drawing on it', () => {
    const { addEffect, bindEffectToTrack } = useVfxStore.getState()
    addEffect(arrow('a'), { holdAtMs: 2000 })
    addEffect(arrow('b'), { holdAtMs: 2000 })
    bindEffectToTrack('a', 4, 2000)
    expect(useVfxStore.getState().holds).toHaveLength(1)
  })

  it('pinning a chain drops the freeze hold it leaves behind', () => {
    const store = useVfxStore.getState()
    store.startLinkedRings()
    store.addLinkedRingNode({ center: [0.2, 0.2] })
    store.addLinkedRingNode({ center: [0.6, 0.6] })
    store.commitLinkedRings({ holdAtMs: 2000 })
    expect(useVfxStore.getState().holds).toHaveLength(1)
    const id = useVfxStore.getState().effects[0]!.id
    useVfxStore
      .getState()
      .setChainNodeTracks(
        id,
        [{ center: [0.2, 0.2], trackId: 3 }, { center: [0.6, 0.6] }],
        2000
      )
    expect(useVfxStore.getState().holds).toEqual([])
  })
})

describe('vfxStore — tool semantics', () => {
  it('remembers independent Free Form, Text and Timer defaults', () => {
    useVfxStore.getState().setFreeFormDefault({ color: '#ef4444', width: 7 })
    useVfxStore.getState().setTextDefault({
      color: '#22c55e',
      fontSize: 20,
    })
    useVfxStore.getState().setTimerDefault({
      color: '#3b82f6',
      fontSize: 32,
    })

    const defaults = useVfxStore.getState().defaults
    expect(defaults.freeForm).toEqual({ color: '#ef4444', width: 7 })
    expect(defaults.text).toEqual({ color: '#22c55e', fontSize: 20 })
    expect(defaults.timer).toEqual({ color: '#3b82f6', fontSize: 32 })
    expect(defaults.straight).toMatchObject({ color: '#facc15', width: 4 })
    expect(defaults.color).toBe('#facc15')
  })

  it('remembers distance labels independently for each arrow shape', () => {
    useVfxStore.getState().setArrowDefault('dribble', { showDistance: true })
    const defaults = useVfxStore.getState().defaults
    expect(defaults.straight.showDistance).toBe(false)
    expect(defaults.dribble.showDistance).toBe(true)
    expect(defaults.lob.showDistance).toBe(false)
  })

  it('copies the active arrow shape distance option into new effects', () => {
    useVfxStore.getState().setArrowDefault('straight', { showDistance: true })
    const effect = makeArrowFromPreview({
      kind: 'arrow',
      start: [0.1, 0.2],
      end: [0.8, 0.7],
    })
    expect(effect.showDistance).toBe(true)
  })

  it('remembers relationship distance defaults independently', () => {
    const store = useVfxStore.getState()
    store.setLinkedRingsDefault({ showDistance: true })
    store.setFormationDefault({ showDistance: true })
    const defaults = useVfxStore.getState().defaults
    expect(defaults.linkedRings.showDistance).toBe(true)
    expect(defaults.formationArea.showDistance).toBe(true)
    expect(defaults.manMark.showDistance).toBe(false)

    store.setManMarkDefault({ showDistance: true })
    expect(useVfxStore.getState().defaults.manMark.showDistance).toBe(true)
  })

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

  it('keeps the player hit aligned with a snapped Zone draft vertex', () => {
    useVfxStore.getState().startZone()
    useVfxStore.getState().addZonePoint([0.25, 0.8], 12)
    expect(useVfxStore.getState().zoneDraft).toEqual({
      points: [[0.25, 0.8]],
      trackIds: [12],
      cursor: null,
    })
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

  it('binds a Zone per vertex and promotes it out of its freeze hold', () => {
    const store = useVfxStore.getState()
    store.startZone()
    store.addZonePoint([0.2, 0.4], 3)
    store.addZonePoint([0.5, 0.7], 8)
    store.addZonePoint([0.8, 0.6])
    store.commitZone({ holdAtMs: 1_000 })
    const zone = useVfxStore.getState().effects[0] as ZoneEffect

    useVfxStore
      .getState()
      .setZonePointTracks(zone.id, zone.points, [3, 8, null], 1_000)

    const next = useVfxStore.getState().effects[0] as ZoneEffect
    expect(next.pointTrackIds).toEqual([3, 8, null])
    expect(next.trackId).toBeUndefined()
    expect(next.holdId).toBeUndefined()
    expect(next.startMs).toBe(1_000)
    expect(isDynamicEffect(next)).toBe(true)
    expect(useVfxStore.getState().holds).toEqual([])
  })

  it('releases every Zone vertex at its supplied live position', () => {
    const store = useVfxStore.getState()
    store.startZone()
    store.addZonePoint([0.2, 0.4])
    store.addZonePoint([0.5, 0.7])
    store.addZonePoint([0.8, 0.6])
    store.commitZone()
    const zone = useVfxStore.getState().effects[0] as ZoneEffect
    store.setZonePointTracks(zone.id, zone.points, [3, 8, null], 1_000)
    useVfxStore.getState().setZonePointTracks(
      zone.id,
      [
        [0.25, 0.45],
        [0.55, 0.75],
        [0.8, 0.6],
      ],
      [null, null, null]
    )

    const next = useVfxStore.getState().effects[0] as ZoneEffect
    expect(next.points).toEqual([
      [0.25, 0.45],
      [0.55, 0.75],
      [0.8, 0.6],
    ])
    expect(next.pointTrackIds).toBeUndefined()
    expect(isDynamicEffect(next)).toBe(false)
  })
})

describe('vfxStore — defaults', () => {
  it('remembers Halo and Spotlight trail settings independently', () => {
    useVfxStore.getState().setSpotlightTrailEnabled('ring', true)
    expect(useVfxStore.getState().defaults.spotlight).toEqual({
      variant: 'ring',
      radiusM: 1.5,
      color: { ring: '#ef4444', beam: '#ef4444' },
      ringStyle: { ring: 'rise-shadow', beam: 'rise-shadow' },
      trailEnabled: { ring: true, beam: false },
      trailDurationMs: 3000,
    })
  })

  it('remembers Halo, Spotlight, Linked Rings and Formation colours independently', () => {
    useVfxStore.getState().setSpotlightColor('ring', '#ffffff')
    useVfxStore.getState().setSpotlightColor('beam', '#3b82f6')
    useVfxStore.getState().setLinkedRingsDefault({ color: '#22c55e' })
    useVfxStore.getState().setFormationDefault({ color: '#a855f7' })

    const defaults = useVfxStore.getState().defaults
    expect(defaults.spotlight.color).toEqual({
      ring: '#ffffff',
      beam: '#3b82f6',
    })
    expect(defaults.linkedRings.color).toBe('#22c55e')
    expect(defaults.formationArea.color).toBe('#a855f7')
  })

  it('remembers all five ring styles and Magnifier colour independently', () => {
    const store = useVfxStore.getState()
    store.setSpotlightRingStyle('ring', 'radar-orbit')
    store.setSpotlightRingStyle('beam', 'radar-orbit')
    store.setLinkedRingsDefault({ ringStyle: 'radar-orbit' })
    store.setFormationDefault({ ringStyle: 'radar-orbit' })
    store.setManMarkDefault({ ringStyle: 'radar-orbit' })
    store.setMagnifierDefault({ color: '#3b82f6' })

    const defaults = useVfxStore.getState().defaults
    expect(defaults.spotlight.ringStyle).toEqual({
      ring: 'radar-orbit',
      beam: 'radar-orbit',
    })
    expect(defaults.linkedRings.ringStyle).toBe('radar-orbit')
    expect(defaults.formationArea.ringStyle).toBe('radar-orbit')
    expect(defaults.manMark.ringStyle).toBe('radar-orbit')
    expect(defaults.magnifier.color).toBe('#3b82f6')
    expect(defaults.color).toBe('#facc15')
  })

  it('per-shape colour setters are independent (no shared global)', () => {
    useVfxStore.getState().setZoneDefault({
      color: '#111111',
      strokeColor: '#222222',
      shineColor: '#666666',
    })
    useVfxStore.getState().setFormationDefault({ color: '#333333' })
    useVfxStore.getState().setTerrainLineDefault({ color: '#444444' })
    useVfxStore.getState().setVisionConeDefault({ color: '#555555' })
    const d = useVfxStore.getState().defaults
    expect(d.zone.color).toBe('#111111')
    expect(d.zone.strokeColor).toBe('#222222')
    expect(d.zone.shineColor).toBe('#666666')
    expect(d.formationArea.color).toBe('#333333')
    expect(d.terrainLine.color).toBe('#444444')
    expect(d.visionCone.color).toBe('#555555')
    // The global shared colour is untouched by per-tool defaults.
    expect(d.color).toBe('#facc15')
  })

  it('remembers the player plate per team', () => {
    const { setPlayerPlateDefault } = useVfxStore.getState()
    setPlayerPlateDefault({ awayColor: '#22c55e' })
    setPlayerPlateDefault({ showSpeed: false })

    expect(useVfxStore.getState().defaults.playerPlate).toEqual({
      homeColor: '#ef4444',
      awayColor: '#22c55e',
      showSpeed: false,
    })
  })

  it('committed zone / formation / vision effects use their own colour', () => {
    useVfxStore.getState().setZoneDefault({
      color: '#abcdef',
      fillStyle: 'striped',
      strokeColor: '#123456',
      shineColor: '#ffffff',
      showDistance: true,
      showArea: true,
    })
    useVfxStore.getState().startZone()
    useVfxStore.getState().addZonePoint([0.1, 0.1])
    useVfxStore.getState().addZonePoint([0.2, 0.1])
    useVfxStore.getState().addZonePoint([0.15, 0.2])
    useVfxStore.getState().commitZone()
    const z = useVfxStore.getState().effects.at(-1) as ZoneEffect
    expect(z.kind).toBe('zone')
    expect(z.color).toBe('#abcdef')
    expect(z.fillStyle).toBe('striped')
    expect(z.stroke).toBe(colorWithAlpha('#123456', 0.95))
    expect(z.shineColor).toBe('#ffffff')
    expect(z.showDistance).toBe(true)
    expect(z.showArea).toBe(true)
    expect(useVfxStore.getState().selectedTool).toBe('select')
    expect(useVfxStore.getState().selectedEffectId).toBe(z.id)

    useVfxStore.getState().setFormationDefault({ color: '#fedcba' })
    useVfxStore.getState().addLinkedRingNode({ center: [0.1, 0.1] })
    useVfxStore.getState().addLinkedRingNode({ center: [0.3, 0.1] })
    useVfxStore.getState().addLinkedRingNode({ center: [0.2, 0.3] })
    useVfxStore.getState().commitFormationArea()
    const formation = useVfxStore
      .getState()
      .effects.at(-1) as FormationAreaEffect
    expect(formation.kind).toBe('formationArea')
    expect(formation.color).toBe('#fedcba')
  })
})

describe('vfxStore — freeze-frame holds', () => {
  it('addEffect with holdAtMs spawns a hold of defaultHoldMs and attaches the effect', () => {
    useVfxStore.getState().addEffect(arrow('a1'), { holdAtMs: 62_400 })
    const s = useVfxStore.getState()
    expect(s.holds).toHaveLength(1)
    expect(s.holds[0]?.sourceMs).toBe(62_400)
    expect(s.holds[0]?.holdDurationMs).toBe(5000)
    expect(s.effects[0]?.holdId).toBe(s.holds[0]?.id)
  })

  it('a second effect on the same frame joins the existing hold', () => {
    useVfxStore.getState().addEffect(arrow('a1'), { holdAtMs: 62_400 })
    useVfxStore.getState().addEffect(arrow('a2'), { holdAtMs: 62_400 })
    const s = useVfxStore.getState()
    expect(s.holds).toHaveLength(1)
    expect(s.effects[0]?.holdId).toBe(s.effects[1]?.holdId)
  })

  it('addEffect without holdAtMs creates no hold, no holdId and no entrance', () => {
    useVfxStore.getState().addEffect(arrow('a1'))
    const s = useVfxStore.getState()
    expect(s.holds).toHaveLength(0)
    expect(s.effects[0]?.holdId).toBeUndefined()
    // Outside a freeze nothing is declared, so the effect keeps exactly the
    // preview and export behaviour it had before entrance animations existed.
    expect(s.effects[0]?.enter).toBeUndefined()
  })

  it('staggers drawings committed onto one freeze so they enter in order', () => {
    const store = useVfxStore.getState()
    store.addEffect(arrow('a1'), { holdAtMs: 62_400 })
    store.addEffect(arrow('a2'), { holdAtMs: 62_400 })
    store.addEffect(arrow('a3'), { holdAtMs: 62_400 })
    const delays = useVfxStore
      .getState()
      .effects.map(effect => effect.enter?.delayMs)
    expect(delays).toEqual([0, ENTER_STAGGER_MS, 2 * ENTER_STAGGER_MS])
    expect(useVfxStore.getState().effects[0]?.enter?.kind).toBe('auto')
  })

  it('counts stagger slots per hold, not across the clip', () => {
    const store = useVfxStore.getState()
    store.addEffect(arrow('a1'), { holdAtMs: 1_000 })
    store.addEffect(arrow('a2'), { holdAtMs: 1_000 })
    store.addEffect(arrow('b1'), { holdAtMs: 9_000 })
    const byId = new Map(
      useVfxStore.getState().effects.map(effect => [effect.id, effect])
    )
    expect(byId.get('b1')?.enter?.delayMs).toBe(0)
    expect(byId.get('a2')?.enter?.delayMs).toBe(ENTER_STAGGER_MS)
  })

  it('respects an entrance the caller already set', () => {
    const enter = { kind: 'fade' as const, durationMs: 250, delayMs: 1_200 }
    useVfxStore
      .getState()
      .addEffect({ ...arrow('a1'), enter }, { holdAtMs: 1_000 })
    expect(useVfxStore.getState().effects[0]?.enter).toEqual(enter)
  })

  it('effect + spawned hold revert together with ONE undo', () => {
    useVfxStore.getState().addEffect(arrow('a1'), { holdAtMs: 1_000 })
    useVfxStore.getState().undo()
    const s = useVfxStore.getState()
    expect(s.effects).toHaveLength(0)
    expect(s.holds).toHaveLength(0)
  })

  it('holds stay sorted by sourceMs', () => {
    useVfxStore.getState().addEffect(arrow('a1'), { holdAtMs: 9_000 })
    useVfxStore.getState().addEffect(arrow('a2'), { holdAtMs: 3_000 })
    expect(useVfxStore.getState().holds.map(h => h.sourceMs)).toEqual([
      3_000, 9_000,
    ])
  })

  it('updateHoldDuration is historised and rejects non-positive values', () => {
    useVfxStore.getState().addEffect(arrow('a1'), { holdAtMs: 1_000 })
    const id = useVfxStore.getState().holds[0]?.id ?? ''
    const pastBefore = useVfxStore.getState().past.length
    useVfxStore.getState().updateHoldDuration(id, 8_000)
    expect(useVfxStore.getState().holds[0]?.holdDurationMs).toBe(8_000)
    expect(useVfxStore.getState().past.length).toBe(pastBefore + 1)
    useVfxStore.getState().updateHoldDuration(id, 0)
    expect(useVfxStore.getState().holds[0]?.holdDurationMs).toBe(8_000)
    useVfxStore.getState().undo()
    expect(useVfxStore.getState().holds[0]?.holdDurationMs).toBe(5_000)
    useVfxStore.getState().redo()
    expect(useVfxStore.getState().holds[0]?.holdDurationMs).toBe(8_000)
  })

  it('removeHold deletes attached effects too, and one undo restores both', () => {
    useVfxStore.getState().addEffect(arrow('a1'), { holdAtMs: 1_000 })
    useVfxStore.getState().addEffect(arrow('a2'), { holdAtMs: 1_000 })
    useVfxStore.getState().addEffect(arrow('free'))
    const id = useVfxStore.getState().holds[0]?.id ?? ''
    useVfxStore.getState().removeHold(id)
    let s = useVfxStore.getState()
    expect(s.holds).toHaveLength(0)
    expect(s.effects.map(e => e.id)).toEqual(['free'])
    useVfxStore.getState().undo()
    s = useVfxStore.getState()
    expect(s.holds).toHaveLength(1)
    expect(s.effects).toHaveLength(3)
  })

  it('commitZone with holdAtMs attaches the zone to the hold', () => {
    const store = useVfxStore.getState()
    store.startZone()
    store.addZonePoint([0.1, 0.1])
    store.addZonePoint([0.5, 0.1])
    store.addZonePoint([0.3, 0.5])
    useVfxStore.getState().commitZone({ holdAtMs: 2_000 })
    const s = useVfxStore.getState()
    expect(s.holds).toHaveLength(1)
    expect(s.effects[0]?.holdId).toBe(s.holds[0]?.id)
  })

  it('clearAll wipes holds with the effects, undoably', () => {
    useVfxStore.getState().addEffect(arrow('a1'), { holdAtMs: 1_000 })
    useVfxStore.getState().clearAll()
    expect(useVfxStore.getState().holds).toHaveLength(0)
    useVfxStore.getState().undo()
    expect(useVfxStore.getState().holds).toHaveLength(1)
  })

  it('setHolds hydrates without creating history', () => {
    useVfxStore
      .getState()
      .setHolds([{ id: 'h1', sourceMs: 5_000, holdDurationMs: 3_000 }])
    const s = useVfxStore.getState()
    expect(s.holds).toHaveLength(1)
    expect(s.past).toEqual([])
  })

  it('setEffects (clip switch) drops the previous clip holds', () => {
    useVfxStore.getState().addEffect(arrow('a1'), { holdAtMs: 1_000 })
    useVfxStore.getState().setEffects([])
    expect(useVfxStore.getState().holds).toHaveLength(0)
  })

  it('setDefaultHoldMs guards invalid values', () => {
    useVfxStore.getState().setDefaultHoldMs(2000)
    expect(useVfxStore.getState().defaults.defaultHoldMs).toBe(2000)
    useVfxStore.getState().setDefaultHoldMs(0)
    expect(useVfxStore.getState().defaults.defaultHoldMs).toBe(2000)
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

describe('vfxStore — which hold a drawing joins', () => {
  it('gives the next frame at 60 fps its own hold', () => {
    // Frame N at PTS 1000, frame N+1 at 1016.67 — inside the old 24 ms
    // tolerance, so the second drawing joined the first frame's hold and
    // vanished the moment it was committed.
    const { addEffect } = useVfxStore.getState()
    addEffect(arrow('first'), { holdAtMs: 1000 })
    addEffect(arrow('second'), { holdAtMs: 1016.67 })
    const { effects, holds } = useVfxStore.getState()
    expect(holds.map(h => h.sourceMs)).toEqual([1000, 1016.67])
    expect(effects[0]?.holdId).not.toBe(effects[1]?.holdId)
  })

  it('joins the hold of the same frame', () => {
    const { addEffect } = useVfxStore.getState()
    addEffect(arrow('a'), { holdAtMs: 1000 })
    addEffect(arrow('b'), { holdAtMs: 1000 })
    const { effects, holds } = useVfxStore.getState()
    expect(holds).toHaveLength(1)
    expect(effects[1]?.holdId).toBe(holds[0]?.id)
  })
})

describe('vfxStore — every commit on a freeze takes a stagger slot', () => {
  const delays = () =>
    useVfxStore.getState().effects.map(e => e.enter?.delayMs ?? null)

  it('a zone committed after an arrow enters after it', () => {
    const store = useVfxStore.getState()
    store.addEffect(arrow('a'), { holdAtMs: 2000 })
    store.startZone()
    store.addZonePoint([0.1, 0.1])
    store.addZonePoint([0.4, 0.1])
    store.addZonePoint([0.25, 0.4])
    useVfxStore.getState().commitZone({ holdAtMs: 2000 })
    expect(delays()).toEqual([0, ENTER_STAGGER_MS])
  })

  it('chains and vision cones get the next slots too', () => {
    const store = useVfxStore.getState()
    store.addEffect(arrow('a'), { holdAtMs: 2000 })
    store.startLinkedRings()
    store.addLinkedRingNode({ center: [0.2, 0.2] })
    store.addLinkedRingNode({ center: [0.6, 0.6] })
    useVfxStore.getState().commitLinkedRings({ holdAtMs: 2000 })
    const again = useVfxStore.getState()
    again.startLinkedRings()
    again.addLinkedRingNode({ center: [0.5, 0.5] })
    again.addLinkedRingNode({ center: [0.3, 0.7] })
    again.addLinkedRingNode({ center: [0.7, 0.7] })
    useVfxStore.getState().commitVisionCone({ holdAtMs: 2000 })
    expect(delays()).toEqual([0, ENTER_STAGGER_MS, 2 * ENTER_STAGGER_MS])
    expect(
      new Set(useVfxStore.getState().effects.map(e => e.holdId)).size
    ).toBe(1)
  })

  it('a commit that is not on a freeze gets no entrance schedule', () => {
    const store = useVfxStore.getState()
    store.startZone()
    store.addZonePoint([0.1, 0.1])
    store.addZonePoint([0.4, 0.1])
    store.addZonePoint([0.25, 0.4])
    useVfxStore.getState().commitZone()
    expect(useVfxStore.getState().effects[0]?.enter).toBeUndefined()
    expect(useVfxStore.getState().holds).toEqual([])
  })
})

describe('vfxStore — hold duration bounds', () => {
  it('clamps an edited duration into the supported range', () => {
    useVfxStore.getState().addEffect(arrow('a'), { holdAtMs: 1_000 })
    const id = useVfxStore.getState().holds[0]?.id ?? ''
    useVfxStore.getState().updateHoldDuration(id, 100_000_000)
    expect(useVfxStore.getState().holds[0]?.holdDurationMs).toBe(600_000)
    useVfxStore.getState().updateHoldDuration(id, 10)
    expect(useVfxStore.getState().holds[0]?.holdDurationMs).toBe(500)
  })
})

describe('vfxStore — switching clips', () => {
  it('drops an unfinished shape so it cannot be completed on another clip', () => {
    const store = useVfxStore.getState()
    store.startZone()
    store.addZonePoint([0.1, 0.1])
    store.addZonePoint([0.4, 0.1])
    useVfxStore.getState().setEffects([])
    expect(useVfxStore.getState().zoneDraft).toBeNull()
    expect(useVfxStore.getState().linkedRingsDraft).toBeNull()
  })
})

describe('vfxStore — the frame a drawing lies on', () => {
  const nodes = (count: number) => {
    const store = useVfxStore.getState()
    store.startLinkedRings()
    for (let i = 0; i < count; i++) {
      store.addLinkedRingNode({ center: [0.2 + i * 0.2, 0.3 + (i % 2) * 0.2] })
    }
  }
  const latest = () => useVfxStore.getState().effects.at(-1)

  it('is kept for what lies on the pitch, paused or playing', () => {
    const { addEffect } = useVfxStore.getState()
    addEffect(arrow('playing'), { groundMs: 1200 })
    expect(latest()).toMatchObject({ id: 'playing', groundMs: 1200 })
    expect(useVfxStore.getState().holds).toEqual([])

    addEffect(arrow('paused'), { groundMs: 2000, holdAtMs: 2000 })
    expect(latest()).toMatchObject({ id: 'paused', groundMs: 2000 })
    addEffect(arrow('freeze'), { holdAtMs: 2000 })
    expect(latest()).toMatchObject({ id: 'freeze', groundMs: 2000 })
  })

  it('is left out for what lies on the screen', () => {
    const { addEffect } = useVfxStore.getState()
    const caption: TextEffect = {
      id: 'caption',
      kind: 'text',
      pos: [0.1, 0.9],
      text: 'High press',
      color: '#fff',
      fontSize: 24,
    }
    addEffect(caption, { groundMs: 1200 })
    expect(latest()?.groundMs).toBeUndefined()
    addEffect(
      {
        id: 'clock',
        kind: 'timer',
        pos: [0.5, 0.1],
        color: '#fff',
        fontSize: 24,
        segments: [],
      },
      { groundMs: 1200 }
    )
    expect(latest()?.groundMs).toBeUndefined()
  })

  it('is kept by every multi-point tool', () => {
    const on = { groundMs: 1200 }
    const store = useVfxStore.getState()
    store.startZone()
    store.addZonePoint([0.1, 0.1])
    store.addZonePoint([0.4, 0.1])
    store.addZonePoint([0.25, 0.4])
    store.commitZone(on)
    nodes(2)
    store.commitLinkedRings(on)
    nodes(3)
    store.commitFormationArea(on)
    nodes(3)
    store.commitVisionCone(on)
    expect(
      useVfxStore.getState().effects.map(e => [e.kind, e.groundMs])
    ).toEqual([
      ['zone', 1200],
      ['linkedRings', 1200],
      ['formationArea', 1200],
      ['visionCone', 1200],
    ])
  })

  it('moves along when the points are read off another frame', () => {
    nodes(2)
    const store = useVfxStore.getState()
    store.commitLinkedRings({ groundMs: 1200 })
    const id = latest()?.id ?? ''
    const here = [
      { center: [0.3, 0.3] as const, trackId: 9 },
      { center: [0.6, 0.6] as const },
    ]
    store.setChainNodeTracks(id, here, 7000)
    expect(latest()?.groundMs).toBe(7000)
    // One that lies on the screen stays there.
    store.updateEffect(id, { groundMs: undefined })
    store.setChainNodeTracks(id, here, 8000)
    expect(latest()?.groundMs).toBeUndefined()
  })
})

describe('vfxStore — when a still drawing shows', () => {
  const effect = (id = 'a') =>
    useVfxStore.getState().effects.find(e => e.id === id)
  const windowOf = (id = 'a') => [effect(id)?.startMs, effect(id)?.endMs]

  it('goes from the freeze to some time after it, to the clip and back', () => {
    const { addEffect, setFreezeScope } = useVfxStore.getState()
    addEffect(arrow('a'), { holdAtMs: 2000 })
    const holdId = effect()?.holdId

    setFreezeScope('a', 'holdAndAfter', 2000)
    expect(effect()?.holdId).toBe(holdId)
    expect(windowOf()).toEqual([2000, 2000 + DEFAULT_AFTER_HOLD_MS])

    setFreezeScope('a', 'clip', 2000)
    expect(effect()?.holdId).toBeUndefined()
    expect(windowOf()).toEqual([undefined, undefined])
    // Nothing is left to freeze for.
    expect(useVfxStore.getState().holds).toEqual([])

    setFreezeScope('a', 'hold', 6000)
    expect(useVfxStore.getState().holds).toMatchObject([{ sourceMs: 6000 }])
    expect(effect()?.holdId).toBe(useVfxStore.getState().holds[0]?.id)
    expect(windowOf()).toEqual([undefined, undefined])
  })

  it('is one undo step, freeze included', () => {
    const { addEffect, setFreezeScope, undo } = useVfxStore.getState()
    addEffect(arrow('a'), { holdAtMs: 2000 })
    const before = useVfxStore.getState()
    setFreezeScope('a', 'clip', 2000)
    undo()
    expect(useVfxStore.getState().effects).toEqual(before.effects)
    expect(useVfxStore.getState().holds).toEqual(before.holds)
  })

  it('keeps its own freeze, whatever frame is on screen', () => {
    const { addEffect, setFreezeScope } = useVfxStore.getState()
    addEffect(arrow('a'), { holdAtMs: 2000 })
    setFreezeScope('a', 'holdAndAfter', 2000)
    setFreezeScope('a', 'hold', 4500)
    expect(useVfxStore.getState().holds).toMatchObject([{ sourceMs: 2000 }])
    expect(windowOf()).toEqual([undefined, undefined])
  })

  it('leaves a freeze to the other drawings on it', () => {
    const { addEffect, setFreezeScope } = useVfxStore.getState()
    addEffect(arrow('a'), { holdAtMs: 2000 })
    addEffect(arrow('b'), { holdAtMs: 2000 })
    setFreezeScope('a', 'clip', 2000)
    expect(useVfxStore.getState().holds).toHaveLength(1)
    // Back on it, it is the last to enter.
    setFreezeScope('a', 'hold', 2000)
    expect(useVfxStore.getState().holds).toHaveLength(1)
    expect(effect('a')?.holdId).toBe(effect('b')?.holdId)
  })

  it('gives a drawing that never was on a freeze its place in the sequence', () => {
    const { addEffect, setFreezeScope } = useVfxStore.getState()
    addEffect(arrow('b'), { holdAtMs: 2000 })
    addEffect(arrow('a'))
    setFreezeScope('a', 'hold', 2000)
    expect(effect('a')?.enter?.delayMs).toBe(ENTER_STAGGER_MS)
  })

  it('locks a drawing from before there was a lock once it leaves its freeze', () => {
    const { setEffects, setHolds, setFreezeScope } = useVfxStore.getState()
    const caption: TextEffect = {
      id: 'caption',
      kind: 'text',
      pos: [0.1, 0.9],
      text: 'High press',
      color: '#fff',
      fontSize: 24,
      holdId: 'h',
    }
    setEffects([{ ...arrow('a'), holdId: 'h' }, caption])
    setHolds([{ id: 'h', sourceMs: 2000, holdDurationMs: 3000 }])
    setFreezeScope('a', 'holdAndAfter', 2000)
    setFreezeScope('caption', 'holdAndAfter', 2000)
    expect(effect('a')?.groundMs).toBe(2000)
    expect(effect('caption')?.groundMs).toBeUndefined()
    // Taken off the pitch by hand, it stays off.
    useVfxStore.getState().updateEffect('a', { groundMs: undefined })
    setFreezeScope('a', 'clip', 2000)
    expect(effect('a')?.groundMs).toBeUndefined()
  })

  it('is not for a drawing that follows a player', () => {
    const { addEffect, bindEffectToTrack, setFreezeScope } =
      useVfxStore.getState()
    addEffect(arrow('a'))
    bindEffectToTrack('a', 7, 4200)
    const before = useVfxStore.getState()
    setFreezeScope('a', 'hold', 4200)
    expect(useVfxStore.getState().effects).toBe(before.effects)
    expect(useVfxStore.getState().past).toBe(before.past)
  })
})
