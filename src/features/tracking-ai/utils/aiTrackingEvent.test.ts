import { describe, expect, it } from 'vitest'

import { matchesAiTrackingEventScope } from './aiTrackingEvent'

const expected = {
  jobId: 'job-2',
  projectId: 'project-a',
  videoId: 'clip-b.mp4',
}

describe('matchesAiTrackingEventScope', () => {
  it('accepts only the exact project, video and job', () => {
    expect(matchesAiTrackingEventScope(expected, expected)).toBe(true)
  })

  it.each([
    [{ ...expected, jobId: 'job-1' }, 'cancelled job'],
    [{ ...expected, projectId: 'project-b' }, 'other project'],
    [{ ...expected, videoId: 'clip-a.mp4' }, 'other clip'],
  ])('rejects an event from a %s', event => {
    expect(matchesAiTrackingEventScope(event, expected)).toBe(false)
  })
})
