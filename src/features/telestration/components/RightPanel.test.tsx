import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { useVfxStore } from '@/features/vfx/store/vfxStore'
import { RightPanel } from './RightPanel'

beforeEach(() => {
  useVfxStore.setState(state => ({
    selectedTool: 'none',
    defaults: {
      ...state.defaults,
      straight: { ...state.defaults.straight, showDistance: false },
      dribble: { ...state.defaults.dribble, showDistance: false },
      lob: { ...state.defaults.lob, showDistance: false },
      linkedRings: { ...state.defaults.linkedRings, showDistance: false },
      formationArea: {
        ...state.defaults.formationArea,
        showDistance: false,
      },
      manMark: { ...state.defaults.manMark, showDistance: false },
      freeForm: { color: '#facc15', width: 4 },
      timer: { color: '#facc15', fontSize: 28 },
    },
  }))
})

describe('RightPanel Basic tool properties', () => {
  it('merges Shapes and Analysis into Tactics in the requested order', () => {
    render(<RightPanel />)

    expect(screen.getByRole('heading', { name: 'Tactics' })).toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Shapes' })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole('heading', { name: 'Analysis' })
    ).not.toBeInTheDocument()

    const titles = [
      'Pitch rectangle',
      'Zone',
      'Formation area',
      'Man-marking',
      'Move player',
      'Vision cone',
      'Terrain line',
      'Text',
      'Timer',
    ]
    const tiles = titles.map(title => screen.getByTitle(title))
    for (let index = 1; index < tiles.length; index += 1) {
      const previous = tiles[index - 1]
      const current = tiles[index]
      if (!previous || !current) throw new Error('Missing Tactics tile')
      expect(
        previous.compareDocumentPosition(current) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
    }
  })

  it('remembers the distance-label option per arrow shape', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Arrow'))
    const shineLabel = screen.getByText('Shine')
    const distanceLabel = screen.getByText('Show distance')
    expect(
      shineLabel.compareDocumentPosition(distanceLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    const distanceSwitch = screen.getByRole('switch', {
      name: 'Show distance',
    })
    fireEvent.click(distanceSwitch)

    expect(useVfxStore.getState().defaults.straight.showDistance).toBe(true)
    expect(useVfxStore.getState().defaults.dribble.showDistance).toBe(false)
    expect(useVfxStore.getState().defaults.lob.showDistance).toBe(false)
    expect(distanceSwitch).toHaveAttribute('data-state', 'checked')
    expect(distanceSwitch).toHaveClass('data-[state=checked]:bg-sky-500')
  })

  it('opens Free Form properties and remembers color and stroke width', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Free form'))
    expect(screen.getByText('Stroke width')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('#ef4444'))
    fireEvent.click(screen.getByRole('button', { name: 'Thick' }))

    expect(useVfxStore.getState().selectedTool).toBe('freeForm')
    expect(useVfxStore.getState().defaults.freeForm).toEqual({
      color: '#ef4444',
      width: 7,
    })
  })

  it('opens Timer properties and remembers label color and size', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Timer'))
    expect(screen.getByText('Text size')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('#3b82f6'))
    fireEvent.click(screen.getByRole('button', { name: '36px' }))

    expect(useVfxStore.getState().selectedTool).toBe('timer')
    expect(useVfxStore.getState().defaults.timer).toEqual({
      color: '#3b82f6',
      fontSize: 36,
    })
  })

  it('configures relationship distances and removes standalone Distance', () => {
    render(<RightPanel />)

    expect(screen.queryByTitle('Distance')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTitle('Linked rings'))
    fireEvent.click(screen.getByRole('switch', { name: 'Show distance' }))
    expect(useVfxStore.getState().defaults.linkedRings.showDistance).toBe(true)

    fireEvent.click(screen.getByTitle('Formation area'))
    fireEvent.click(screen.getByRole('switch', { name: 'Show distance' }))
    expect(useVfxStore.getState().defaults.formationArea.showDistance).toBe(
      true
    )

    fireEvent.click(screen.getByTitle('Man-marking'))
    const manMarkSwitch = screen.getByRole('switch', {
      name: 'Show distance',
    })
    fireEvent.click(manMarkSwitch)
    expect(useVfxStore.getState().defaults.manMark.showDistance).toBe(true)
    expect(manMarkSwitch).toHaveClass('data-[state=checked]:bg-sky-500')
  })
})
