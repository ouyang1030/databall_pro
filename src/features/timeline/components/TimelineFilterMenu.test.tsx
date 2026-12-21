import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { NO_FILTER, type CodeNode } from '../utils/timelineFilter'
import { TimelineFilterMenu } from './TimelineFilterMenu'

const codes: CodeNode[] = [
  {
    source: null,
    path: ['Build up'],
    children: [
      { source: null, path: ['Build up', null, 'Zone 14'], children: [] },
      { source: null, path: ['Build up', null, 'Zone 3'], children: [] },
    ],
  },
]
const onChange = vi.fn()

const renderMenu = async (total = 5) => {
  render(
    <TimelineFilterMenu
      codes={total ? codes : []}
      qualifiers={total ? [{ group: 'Player', texts: ['10', '14'] }] : []}
      filter={NO_FILTER}
      shown={total}
      total={total}
      onChange={onChange}
    />
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Find and filter' }))
  return user
}
const input = () => screen.getByRole('combobox')
const options = () => screen.getAllByRole('option').map(o => o.textContent)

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
    expect(options()).toEqual(['Go to frame 14', 'Build up › Zone 14', '14'])
    await user.keyboard('{Enter}')
    expect(usePlaybackStore.getState().currentFrame).toBe(14)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('goes to frames without any annotation', async () => {
    const user = await renderMenu(0)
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

  it('is disabled with neither a video nor annotations', () => {
    act(() => usePlaybackStore.setState({ isVideoLoaded: false }))
    render(
      <TimelineFilterMenu
        codes={[]}
        qualifiers={[]}
        filter={NO_FILTER}
        shown={0}
        total={0}
        onChange={onChange}
      />
    )
    expect(
      screen.getByRole('button', { name: 'Find and filter' })
    ).toBeDisabled()
  })
})
