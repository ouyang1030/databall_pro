import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useProjectStore } from '@/shared/stores/projectStore'
import { mockProject } from '@/test/mocks'
import { StatsReview } from './StatsReview'

it('plays a relinked video after the previous file failed', async () => {
  const link = (videoPath: string) =>
    useProjectStore.setState({ currentProject: { ...mockProject, videoPath } })
  link('/missing.mp4')
  const { container } = render(
    <StatsReview
      moments={[{ start: 1, end: 3, caption: 'Pass' }]}
      onJump={vi.fn()}
    />
  )
  const video = () => container.querySelector('video')
  await waitFor(() => expect(video()?.src).toContain('/missing.mp4'))
  fireEvent.error(video()!)
  expect(video()).toBeNull()
  act(() => link('/found.mp4'))
  await waitFor(() => expect(video()?.src).toContain('/found.mp4'))
})
