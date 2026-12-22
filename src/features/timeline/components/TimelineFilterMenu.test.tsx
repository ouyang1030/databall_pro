import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import type { FilterOptions } from '../hooks/useTimelineFilter'
import { NO_FILTER, type CodeNode } from '../utils/timelineFilter'
import { TimelineFilterMenu } from './TimelineFilterMenu'

const codes: CodeNode[] = [
  {
    source: null,
    path: ['Build up'],
    children: [
      { source: null, path: ['Build up', null, 'Zone 3'], children: [] },
      { source: null, path: ['Build up', null, 'Zone 14'], children: [] },
    ],
  },
]
const onChange = vi.fn()

const offers = (change: Partial<FilterOptions> = {}): FilterOptions => ({
  kinds: [],
  sources: [null],
  teams: null,
  times: false,
  codes,
  qualifiers: [{ group: 'Player', texts: ['10', '14'] }],
  shown: 5,
  total: 5,
  ...change,
})
const nothing = offers({ codes: [], qualifiers: [], shown: 0, total: 0 })

const renderMenu = async (options = offers()) => {
  render(
    <TimelineFilterMenu
      filter={NO_FILTER}
      options={options}
      onChange={onChange}
    />
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Find and filter' }))
  return user
}
const input = () => screen.getByRole('combobox', { name: 'Find and filter' })
const listed = () => screen.getAllByRole('option').map(o => o.textContent)

describe('TimelineFilterMenu', () => {
  beforeEach(() => {
    onChange.mockClear()
    usePlaybackStore.setState({
      isVideoLoaded: true,
      totalFrames: 3000,
      currentFrame: 0,
      seekTrigger: null,
    })
  })

  it('goes to the typed frame on Enter and closes', async () => {
    const user = await renderMenu()
    expect(input()).toHaveFocus()
    await user.type(input(), ' 120 {Enter}')
    expect(usePlaybackStore.getState().seekTrigger?.frame).toBe(120)
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('goes to the frame first when names hold the number too', async () => {
    const user = await renderMenu()
    await user.type(input(), '14')
    expect(listed()).toEqual(['Go to frame 14', 'Build up › Zone 14', '14'])
    await user.keyboard('{Enter}')
    expect(usePlaybackStore.getState().currentFrame).toBe(14)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('goes to frames without any annotation', async () => {
    const user = await renderMenu(nothing)
    await user.type(input(), '2999{Enter}')
    expect(usePlaybackStore.getState().currentFrame).toBe(2999)
  })

  it('says the range of a frame outside the video', async () => {
    const user = await renderMenu()
    await user.type(input(), '3000{Enter}')
    expect(screen.getByText('Frame must be between 0 and 2999')).toBeVisible()
    expect(usePlaybackStore.getState().seekTrigger).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('finds a code below its parent and chooses it', async () => {
    const user = await renderMenu()
    await user.type(input(), 'build 3{Enter}')
    expect(onChange).toHaveBeenCalledWith({
      ...NO_FILTER,
      codes: [{ source: null, path: ['Build up', null, 'Zone 3'] }],
    })
  })

  it('offers no frame without a video', async () => {
    usePlaybackStore.setState({ isVideoLoaded: false })
    const user = await renderMenu()
    await user.type(input(), '120')
    expect(screen.getByText('Nothing found')).toBeVisible()
  })

  it('keeps codes closed until asked to open them', async () => {
    const user = await renderMenu()
    const shown = ['Build up', '10', '14', '(None)']
    expect(listed()).toEqual([...shown, 'With notes', 'Without an end frame'])
    await user.click(document.querySelector('[data-expand]')!)
    expect(listed().slice(0, 3)).toEqual(['Build up', 'Zone 3', 'Zone 14'])
    expect(onChange).not.toHaveBeenCalled()
    await user.click(document.querySelector('[data-expand]')!)
    expect(listed().slice(0, 2)).toEqual(['Build up', '10'])
  })

  it('opens and closes the highlighted code with the arrows', async () => {
    const user = await renderMenu()
    await user.keyboard('{ArrowRight}')
    expect(listed().slice(0, 2)).toEqual(['Build up', 'Zone 3'])
    await user.keyboard('{ArrowDown}{Enter}')
    expect(onChange).toHaveBeenCalledWith({
      ...NO_FILTER,
      codes: [{ source: null, path: ['Build up', null, 'Zone 3'] }],
    })
    await user.keyboard('{ArrowUp}{ArrowLeft}')
    expect(listed().slice(0, 2)).toEqual(['Build up', '10'])
  })

  it('searches below closed codes, pasted text too', async () => {
    const user = await renderMenu()
    await user.click(input())
    await user.paste('zone 14')
    expect(listed()).toEqual(['Build up › Zone 14'])
    await user.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledWith({
      ...NO_FILTER,
      codes: [{ source: null, path: ['Build up', null, 'Zone 14'] }],
    })
  })

  it('offers no source, team or time where there is nothing to choose', async () => {
    await renderMenu()
    expect(screen.queryByRole('group', { name: 'Sources' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Team' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Time Filter' })).toBeNull()
  })

  it('chooses several sources and always keeps one', async () => {
    const kinds: FilterOptions['kinds'] = ['phase', 'event']
    const user = await renderMenu(offers({ kinds, sources: [null, 'phase'] }))
    const source = (name: string) => screen.getByRole('button', { name })
    expect(source('FIFA phases')).toHaveAttribute('aria-pressed', 'true')
    expect(source('FIFA events')).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByRole('button', { name: 'FIFA players' })).toBeNull()
    await user.click(source('FIFA events'))
    expect(onChange).toHaveBeenLastCalledWith({
      ...NO_FILTER,
      sources: [null, 'phase', 'event'],
    })
    await user.click(source('My annotations'))
    expect(onChange).toHaveBeenLastCalledWith({
      ...NO_FILTER,
      sources: ['phase'],
    })
  })

  it('does not let the only source go', async () => {
    await renderMenu(offers({ kinds: ['phase'], sources: ['phase'] }))
    expect(screen.getByRole('button', { name: 'FIFA phases' })).toBeDisabled()
  })

  it('chooses a team by its name, and a half', async () => {
    const user = await renderMenu(
      offers({ teams: { home: 'Reds' }, times: true })
    )
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Team' }),
      'Home (Reds)'
    )
    expect(onChange).toHaveBeenLastCalledWith({ ...NO_FILTER, team: 'home' })
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Time Filter' }),
      'sh'
    )
    expect(onChange).toHaveBeenLastCalledWith({ ...NO_FILTER, time: 'sh' })
  })

  it('is disabled with neither a video nor annotations', () => {
    act(() => usePlaybackStore.setState({ isVideoLoaded: false }))
    render(
      <TimelineFilterMenu
        filter={NO_FILTER}
        options={nothing}
        onChange={onChange}
      />
    )
    expect(
      screen.getByRole('button', { name: 'Find and filter' })
    ).toBeDisabled()
  })
})
