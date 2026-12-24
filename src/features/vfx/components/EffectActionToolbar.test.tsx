import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useVfxStore } from '@/shared/stores/vfxStore'
import { VfxVideoProvider } from '../context/VfxVideoContext'
import type {
  Arc3dEffect,
  ArrowEffect,
  ManMarkEffect,
  SpotlightEffect,
  TextEffect,
  TimerEffect,
  VfxEffect,
  ZoneEffect,
} from '../types'
import { EffectActionToolbar } from './EffectActionToolbar'

const arrow: ArrowEffect = {
  id: 'arrow',
  kind: 'arrow',
  start: [0.2, 0.5],
  end: [0.6, 0.5],
  color: 'rgba(250, 204, 21, 0.95)',
  width: 4,
}
const text: TextEffect = {
  id: 'text',
  kind: 'text',
  pos: [0.4, 0.5],
  text: 'High pres',
  color: '#ffffff',
  fontSize: 24,
}

const video = document.createElement('video')
Object.defineProperty(video, 'duration', { value: 20 })

/** The bar over the only drawing there is, as the panel shows it. */
function Bar({ handlers }: { handlers: Record<string, () => void> }) {
  const effect = useVfxStore(s => s.effects[0])
  if (!effect) return null
  return (
    <VfxVideoProvider value={video}>
      <EffectActionToolbar
        effect={effect}
        dims={{ width: 640, height: 360, dpr: 1 }}
        onConfirm={vi.fn()}
        onTrack={vi.fn()}
        onDelete={vi.fn()}
        onLockToGround={vi.fn()}
        frameMs={() => 6000}
        onScope={scope =>
          useVfxStore.getState().setFreezeScope(effect.id, scope, 6000)
        }
        onSetEnter={vi.fn()}
        onReplayEnter={vi.fn()}
        {...handlers}
      />
    </VfxVideoProvider>
  )
}

const show = (effect: VfxEffect, handlers = {}) => {
  useVfxStore.getState().setEffects([effect])
  render(<Bar handlers={handlers} />)
}
const stored = () => useVfxStore.getState().effects[0]
const undoSteps = () => useVfxStore.getState().past.length
const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole('button', { name }))
const type = (label: string, value: string) => {
  const field = screen.getByLabelText(label)
  fireEvent.focus(field)
  fireEvent.change(field, { target: { value } })
  fireEvent.blur(field)
}

beforeEach(() => useVfxStore.getState().setEffects([]))

describe('EffectActionToolbar', () => {
  it('has a row of settings between the actions', () => {
    const pair: ManMarkEffect = {
      id: 'mark',
      kind: 'manMark',
      defenderTrackId: 3,
      attackerTrackId: 7,
      tracking: false,
      defenderCenter: [0.3, 0.8],
      attackerCenter: [0.6, 0.75],
      ringStyle: 'rise-shadow',
    }
    show(pair)
    expect(
      screen.getAllByRole('button').map(b => b.getAttribute('aria-label'))
    ).toEqual([
      'Confirm',
      'Track player',
      'Properties',
      'Display time',
      'Entrance',
      'Delete',
    ])
  })
})

describe('Properties', () => {
  it('recolours one drawing, as see-through as before, in one undo step', () => {
    show(arrow)
    press('Properties')
    expect(screen.getByRole('button', { name: '#facc15' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    press('#3b82f6')
    expect(stored()).toEqual({ ...arrow, color: 'rgba(59, 130, 246, 0.95)' })
    expect(undoSteps()).toBe(1)
    useVfxStore.getState().undo()
    expect(stored()).toEqual(arrow)
  })

  it('leaves the settings of the tool alone', () => {
    show(arrow)
    const before = useVfxStore.getState().defaults
    press('Properties')
    press('#3b82f6')
    press('Thick')
    expect(stored()).toMatchObject({ width: 7 })
    expect(useVfxStore.getState().defaults).toBe(before)
  })

  it('changes a text while it is typed, as one undo step', () => {
    show(text)
    press('Properties')
    const field = screen.getByLabelText('Text')
    fireEvent.focus(field)
    fireEvent.change(field, { target: { value: 'High press' } })
    expect(stored()).toMatchObject({ text: 'High press' })
    fireEvent.change(field, { target: { value: 'High press!' } })
    fireEvent.blur(field)
    expect(undoSteps()).toBe(1)
    useVfxStore.getState().undo()
    expect(stored()).toEqual(text)
  })

  it('never leaves a label without text', () => {
    show(text)
    press('Properties')
    type('Text', '  ')
    expect(stored()).toEqual(text)
    expect(screen.getByLabelText('Text')).toHaveValue('High pres')
  })

  it('brings the old text back on Escape', () => {
    show(text)
    press('Properties')
    const field = screen.getByLabelText('Text')
    fireEvent.focus(field)
    fireEvent.change(field, { target: { value: 'Something else' } })
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(stored()).toEqual(text)
    expect(undoSteps()).toBe(0)
  })

  it('gives a lob the width of the preset', () => {
    const lob: Arc3dEffect = {
      id: 'lob',
      kind: 'arc3d',
      start: [0.2, 0.5],
      end: [0.6, 0.5],
      color: '#ffffff',
      arcHeightM: 5,
      shaftWidthM: 0.52,
    }
    show(lob)
    press('Properties')
    expect(screen.getByRole('button', { name: 'Medium' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    press('Thick')
    expect((stored() as Arc3dEffect).shaftWidthM).toBeCloseTo(0.91)
  })

  it('switches a trail on and off', () => {
    const ring: SpotlightEffect = {
      id: 'ring',
      kind: 'spotlight',
      variant: 'ring',
      center: [0.5, 0.5],
      radiusM: 1.5,
      color: '#ffffff',
      ringStyle: 'rise-shadow',
    }
    show(ring)
    press('Properties')
    fireEvent.click(screen.getByRole('switch', { name: 'Trail' }))
    expect(stored()).toMatchObject({ trail: { durationMs: 3000 } })
    fireEvent.click(screen.getByRole('switch', { name: 'Trail' }))
    expect(stored()).toEqual({ ...ring, trail: undefined })
  })

  it('offers the lock to the pitch for what can lie on it', () => {
    const onLockToGround = vi.fn()
    show(arrow, { onLockToGround })
    press('Properties')
    const lock = screen.getByRole('switch', { name: 'Lock to pitch' })
    expect(lock).not.toBeChecked()
    fireEvent.click(lock)
    expect(onLockToGround).toHaveBeenCalledExactlyOnceWith(true)
  })

  it('has no lock for a drawing that follows a player', () => {
    const zone: ZoneEffect = {
      id: 'zone',
      kind: 'zone',
      points: [
        [0.1, 0.5],
        [0.3, 0.5],
        [0.2, 0.8],
      ],
      pointTrackIds: [4, null, null],
      color: '#facc15',
      stroke: '#ef4444',
      strokeWidth: 2,
      groundMs: 1000,
    }
    show(zone)
    press('Properties')
    expect(screen.queryByRole('switch', { name: 'Lock to pitch' })).toBeNull()
  })
})

describe('Display time', () => {
  const pressed = () =>
    screen
      .queryAllByRole('button', { pressed: true })
      .map(button => button.textContent)

  it('lets a drawing stay after its freeze', () => {
    useVfxStore.getState().setEffects([])
    useVfxStore.getState().addEffect(arrow, { holdAtMs: 6000 })
    render(<Bar handlers={{}} />)
    press('Display time')
    expect(pressed()).toEqual(['This freeze only'])
    expect(screen.queryByLabelText('After the freeze (s)')).toBeNull()

    press('Freeze + afterwards')
    expect(pressed()).toEqual(['Freeze + afterwards'])
    expect(screen.getByLabelText('After the freeze (s)')).toHaveValue(5)

    type('After the freeze (s)', '2.5')
    expect(stored()).toMatchObject({ startMs: 6000, endMs: 8500 })

    // Without a number it stays to the end of the clip.
    type('After the freeze (s)', '')
    expect(stored()?.endMs).toBeUndefined()
    expect(pressed()).toEqual(['Freeze + afterwards'])
    expect(screen.getByLabelText('After the freeze (s)')).toHaveAttribute(
      'placeholder',
      '14'
    )
  })

  it('sets how long the freeze is', () => {
    useVfxStore.getState().setEffects([])
    useVfxStore.getState().addEffect(arrow, { holdAtMs: 6000 })
    render(<Bar handlers={{}} />)
    press('Display time')
    type('Freeze duration (s)', '8')
    expect(useVfxStore.getState().holds[0]?.holdDurationMs).toBe(8000)
    // Zero is no freeze.
    type('Freeze duration (s)', '0')
    expect(useVfxStore.getState().holds[0]?.holdDurationMs).toBe(8000)
  })

  it('gives a drawing without a freeze a start and an end', () => {
    show(arrow)
    press('Display time')
    expect(pressed()).toEqual(['Whole clip'])
    type('End (s)', '9')
    type('Start (s)', '4')
    expect(stored()).toMatchObject({ startMs: 4000, endMs: 9000 })
    expect(pressed()).toEqual([])
    expect(undoSteps()).toBe(2)

    // Never the wrong way round, and no end after that of the clip.
    type('End (s)', '1')
    expect(stored()?.endMs).toBe(4000)
    type('End (s)', '30')
    expect(stored()?.endMs).toBeUndefined()

    press('Whole clip')
    expect(stored()).toMatchObject({ startMs: undefined, endMs: undefined })
  })

  it('takes over the time on screen', () => {
    show(arrow)
    press('Display time')
    const [start, end] = screen.getAllByRole('button', { name: 'Current time' })
    if (!start || !end) throw new Error('two fields expected')
    fireEvent.click(end)
    expect(stored()?.endMs).toBe(6000)
    fireEvent.click(start)
    expect(stored()?.startMs).toBe(6000)
  })

  it('does not count what is typed before it is finished', () => {
    show({ ...arrow, endMs: 9000 })
    press('Display time')
    const field = screen.getByLabelText('End (s)')
    fireEvent.focus(field)
    fireEvent.change(field, { target: { value: '1' } })
    expect(stored()?.endMs).toBe(9000)
    fireEvent.keyDown(field, { key: 'Escape' })
    fireEvent.blur(field)
    expect(stored()?.endMs).toBe(9000)
  })

  it('has no freeze for what is on the real timeline', () => {
    const timer: TimerEffect = {
      id: 'clock',
      kind: 'timer',
      pos: [0.5, 0.1],
      color: '#ffffff',
      fontSize: 24,
      segments: [],
      startMs: 2000,
    }
    show(timer)
    press('Display time')
    expect(screen.queryByRole('button', { name: 'Whole clip' })).toBeNull()
    type('End (s)', '12')
    expect(stored()?.endMs).toBe(12_000)
  })
})

describe('Entrance', () => {
  it('can take the delay away', () => {
    const onSetEnter = vi.fn()
    show(
      { ...arrow, enter: { kind: 'auto', durationMs: 450, delayMs: 300 } },
      { onSetEnter }
    )
    press('Entrance')
    type('Delay (s)', '0')
    expect(onSetEnter).toHaveBeenCalledExactlyOnceWith({
      kind: 'auto',
      durationMs: 450,
      delayMs: 0,
    })
  })
})
