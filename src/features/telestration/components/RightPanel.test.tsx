import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { useVfxStore } from '@/shared/stores/vfxStore'
import { RightPanel } from './RightPanel'

beforeEach(() => {
  useVfxStore.setState(state => ({
    selectedTool: 'none',
    defaults: {
      ...state.defaults,
      straight: { ...state.defaults.straight, showDistance: false },
      dribble: { ...state.defaults.dribble, showDistance: false },
      lob: { ...state.defaults.lob, showDistance: false },
      spotlight: {
        ...state.defaults.spotlight,
        variant: 'ring',
        color: { ring: '#ef4444', beam: '#ef4444' },
        ringStyle: { ring: 'rise-shadow', beam: 'rise-shadow' },
        trailEnabled: { ring: false, beam: false },
      },
      linkedRings: {
        ...state.defaults.linkedRings,
        color: '#ef4444',
        ringStyle: 'rise-shadow',
        showDistance: false,
      },
      formationArea: {
        ...state.defaults.formationArea,
        color: '#ef4444',
        ringStyle: 'rise-shadow',
        showDistance: false,
      },
      magnifier: {
        ...state.defaults.magnifier,
        color: '#facc15',
        zoom: 2,
      },
      zone: {
        ...state.defaults.zone,
        fillStyle: 'solid',
        showDistance: false,
        showArea: false,
      },
      manMark: {
        ...state.defaults.manMark,
        ringStyle: 'rise-shadow',
        showDistance: false,
      },
      playerPlate: {
        homeColor: '#ef4444',
        awayColor: '#3b82f6',
        showSpeed: true,
      },
      freeForm: { color: '#facc15', width: 4 },
      timer: { color: '#facc15', fontSize: 24 },
      text: { color: '#facc15', fontSize: 24 },
    },
  }))
})

describe('RightPanel Basic tool properties', () => {
  it('does not expose an unimplemented Masking section', () => {
    render(<RightPanel />)

    expect(screen.queryByText('Masking')).not.toBeInTheDocument()
    expect(screen.queryByText('Coming soon.')).not.toBeInTheDocument()
  })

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
    fireEvent.click(screen.getByRole('button', { name: '32px' }))

    expect(useVfxStore.getState().selectedTool).toBe('timer')
    expect(useVfxStore.getState().defaults.timer).toEqual({
      color: '#3b82f6',
      fontSize: 32,
    })
  })

  it('opens Text properties and remembers its own label color and size', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Text'))
    expect(screen.getByText('Text size')).toBeInTheDocument()
    expect(screen.getByText('Small')).toBeInTheDocument()
    expect(screen.getByText('Medium')).toBeInTheDocument()
    expect(screen.getByText('Large')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '16px' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '24px' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '32px' })).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('#ef4444'))
    fireEvent.click(screen.getByRole('button', { name: '16px' }))

    expect(useVfxStore.getState().selectedTool).toBe('text')
    expect(useVfxStore.getState().defaults.text).toEqual({
      color: '#ef4444',
      fontSize: 16,
    })
    expect(useVfxStore.getState().defaults.timer).toEqual({
      color: '#facc15',
      fontSize: 24,
    })
  })

  it('configures independent three-second Halo / Spotlight trail defaults', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Halo'))
    expect(screen.getByTitle('Show the previous 3 seconds')).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: '#27272a' })
    ).not.toBeInTheDocument()
    const trailSwitch = screen.getByRole('switch', { name: 'Trail' })
    fireEvent.click(trailSwitch)

    expect(useVfxStore.getState().selectedTool).toBe('spotlight')
    expect(useVfxStore.getState().defaults.spotlight).toMatchObject({
      variant: 'ring',
      trailEnabled: { ring: true, beam: false },
      trailDurationMs: 3000,
    })
    expect(trailSwitch).toHaveClass('data-[state=checked]:bg-sky-500')

    fireEvent.click(screen.getByTitle('Spotlight'))
    expect(screen.getByRole('switch', { name: 'Trail' })).not.toBeChecked()
  })

  it('remembers ring-tool colours independently', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Halo'))
    fireEvent.click(screen.getByLabelText('#ffffff'))

    fireEvent.click(screen.getByTitle('Spotlight'))
    fireEvent.click(screen.getByLabelText('#3b82f6'))

    fireEvent.click(screen.getByTitle('Linked rings'))
    fireEvent.click(screen.getByLabelText('#22c55e'))

    fireEvent.click(screen.getByTitle('Formation area'))
    fireEvent.click(screen.getByLabelText('#a855f7'))

    const defaults = useVfxStore.getState().defaults
    expect(defaults.spotlight.color).toEqual({
      ring: '#ffffff',
      beam: '#3b82f6',
    })
    expect(defaults.linkedRings.color).toBe('#22c55e')
    expect(defaults.formationArea.color).toBe('#a855f7')
  })

  it('shows ring style first and remembers it for all five ring tools', () => {
    render(<RightPanel />)

    for (const title of [
      'Halo',
      'Spotlight',
      'Linked rings',
      'Man-marking',
      'Formation area',
    ]) {
      fireEvent.click(screen.getByTitle(title))
      const styleLabel = screen.getByText('Ring style')
      const nextLabel =
        title === 'Man-marking'
          ? screen.getByText('Show distance')
          : screen.getByText('Color')
      expect(
        styleLabel.compareDocumentPosition(nextLabel) &
          Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Radar' }))
    }

    const defaults = useVfxStore.getState().defaults
    expect(defaults.spotlight.ringStyle).toEqual({
      ring: 'radar-orbit',
      beam: 'radar-orbit',
    })
    expect(defaults.linkedRings.ringStyle).toBe('radar-orbit')
    expect(defaults.manMark.ringStyle).toBe('radar-orbit')
    expect(defaults.formationArea.ringStyle).toBe('radar-orbit')
  })

  it('remembers Magnifier colour and zoom without changing lens size', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Magnifier'))
    const colorLabel = screen.getByText('Color')
    const zoomLabel = screen.getByText('Magnifier zoom')
    expect(
      colorLabel.compareDocumentPosition(zoomLabel) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    const blue = screen.getByLabelText('#3b82f6')
    fireEvent.click(blue)
    fireEvent.click(screen.getByRole('button', { name: 'Large 3×' }))

    const defaults = useVfxStore.getState().defaults
    expect(defaults.magnifier.color).toBe('#3b82f6')
    expect(defaults.magnifier.zoom).toBe(3)
    expect(defaults.magnifier.radius).toBe(0.12)
    expect(defaults.color).toBe('#facc15')
    expect(blue).toHaveAttribute('aria-pressed', 'true')
    expect(blue).toHaveClass('ring-sky-400')
  })

  it('arms Player tag and remembers a colour per team and the speed', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Player tag'))
    expect(useVfxStore.getState().selectedTool).toBe('playerPlate')
    // The home team's colours come first.
    const [homeYellow] = screen.getAllByLabelText('#facc15')
    if (!homeYellow) throw new Error('colours')
    fireEvent.click(homeYellow)
    fireEvent.click(screen.getByRole('switch', { name: 'Show speed' }))

    expect(useVfxStore.getState().defaults.playerPlate).toEqual({
      homeColor: '#facc15',
      awayColor: '#3b82f6',
      showSpeed: false,
    })
  })

  it('keeps Terrain Line thin and removes its stroke-width control', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Terrain line'))

    expect(screen.getByText('Color')).toBeInTheDocument()
    expect(screen.queryByText('Stroke width')).not.toBeInTheDocument()
    expect(useVfxStore.getState().defaults.terrainLine.width).toBe(2)
  })

  it('configures Zone fill, border, shine, distance and area', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Zone'))
    const fillStyleRow = screen.getByText('Fill style')
    const fillColorRow = screen.getByText('Fill color')
    expect(fillStyleRow.parentElement).toHaveClass('space-y-1.5')
    expect(fillStyleRow.nextElementSibling).toHaveClass(
      'grid',
      'grid-cols-2',
      'gap-1.5'
    )
    expect(
      fillStyleRow.compareDocumentPosition(fillColorRow) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    const stripedButton = screen.getByRole('button', { name: 'Striped' })
    expect(stripedButton.querySelector('svg')).toHaveClass('h-6', 'w-6')
    expect(stripedButton.querySelector('svg > rect')).toHaveAttribute(
      'width',
      '18'
    )
    expect(screen.getByText('Striped')).toBeInTheDocument()
    fireEvent.click(stripedButton)
    expect(stripedButton).toHaveClass(
      'border-sky-500/60',
      'bg-sky-500/10',
      'text-sky-200'
    )
    const borderRow = screen.getByText('Border color').parentElement
    const shineRow = screen.getByText('Shine color').parentElement
    if (!borderRow || !shineRow) throw new Error('Missing Zone colour rows')
    fireEvent.click(within(borderRow).getByRole('button', { name: '#3b82f6' }))
    fireEvent.click(within(shineRow).getByRole('button', { name: '#a855f7' }))
    fireEvent.click(screen.getByRole('switch', { name: 'Show distance' }))
    const areaSwitch = screen.getByRole('switch', { name: 'Show area' })
    fireEvent.click(areaSwitch)

    expect(screen.queryByText('Fill opacity')).not.toBeInTheDocument()
    expect(useVfxStore.getState().defaults.zone.fillStyle).toBe('striped')
    expect(useVfxStore.getState().defaults.zone.strokeColor).toBe('#3b82f6')
    expect(useVfxStore.getState().defaults.zone.shineColor).toBe('#a855f7')
    expect(useVfxStore.getState().defaults.zone.showDistance).toBe(true)
    expect(useVfxStore.getState().defaults.zone.showArea).toBe(true)
    expect(areaSwitch).toHaveClass('data-[state=checked]:bg-sky-500')
  })

  it('configures relationship distances and removes standalone Distance', () => {
    render(<RightPanel />)

    expect(screen.queryByTitle('Distance')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTitle('Linked rings'))
    fireEvent.click(screen.getByRole('switch', { name: 'Show distance' }))
    expect(useVfxStore.getState().defaults.linkedRings.showDistance).toBe(true)

    fireEvent.click(screen.getByTitle('Formation area'))
    expect(screen.queryByText('Fill opacity')).not.toBeInTheDocument()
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
