import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { TimelineSeekControl } from './TimelineSeekControl'
import { usePlaybackStore } from '@/shared/stores/playbackStore'

const openSeek = async () => {
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Go to frame' }))
  return user
}
const input = () => screen.getByRole('textbox', { name: 'Go to frame' })

describe('TimelineSeekControl', () => {
  beforeEach(() => {
    usePlaybackStore.setState({
      isVideoLoaded: true,
      totalFrames: 3000,
      currentFrame: 0,
      seekTrigger: null,
    })
  })

  it('moves the playhead to the typed frame on Enter and closes', async () => {
    render(<TimelineSeekControl />)
    const user = await openSeek()
    expect(input()).toHaveFocus()

    await user.type(input(), ' 120 {Enter}')

    const state = usePlaybackStore.getState()
    expect(state.currentFrame).toBe(120)
    expect(state.seekTrigger?.frame).toBe(120)
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it.each([
    ['12.5', 'Enter a whole frame number'],
    ['-5', 'Enter a whole frame number'],
    ['1:23', 'Enter a whole frame number'],
    ['3000', 'Frame must be between 0 and 2999'],
  ])('rejects %s without seeking', async (query, message) => {
    render(<TimelineSeekControl />)
    const user = await openSeek()

    await user.type(input(), `${query}{Enter}`)

    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(usePlaybackStore.getState().seekTrigger).toBeNull()
    expect(input()).toBeInTheDocument()
  })

  it('accepts the last frame', async () => {
    render(<TimelineSeekControl />)
    const user = await openSeek()

    await user.type(input(), '2999{Enter}')

    expect(usePlaybackStore.getState().currentFrame).toBe(2999)
  })

  it('clears the query when reopened', async () => {
    render(<TimelineSeekControl />)
    const user = await openSeek()
    await user.type(input(), '42')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('textbox')).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Go to frame' }))

    expect(input()).toHaveValue('')
    expect(usePlaybackStore.getState().seekTrigger).toBeNull()
  })

  it('is disabled until a video with known frames is loaded', () => {
    usePlaybackStore.setState({ isVideoLoaded: false })
    render(<TimelineSeekControl />)
    expect(screen.getByRole('button', { name: 'Go to frame' })).toBeDisabled()

    act(() =>
      usePlaybackStore.setState({ isVideoLoaded: true, totalFrames: 0 })
    )
    expect(screen.getByRole('button', { name: 'Go to frame' })).toBeDisabled()
  })
})
