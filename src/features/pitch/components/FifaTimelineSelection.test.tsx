import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { FifaTimelineSummary } from '@/lib/bindings'
import { FifaTimelineSelection } from './FifaTimelineSelection'
import {
  choiceCounts,
  defaultTimelineChoice,
  timelineRequest,
  type FifaTimelineChoice,
} from '../utils/fifaTimeline'

const summary = (
  name: string,
  attributeCount: number
): FifaTimelineSummary => ({
  path: `/delivery/events/${name}`,
  name,
  sizeBytes: 1,
  rowCount: 5,
  clipCount: 9,
  attributeCount,
  teams: ['AAA', 'BBB'],
  counts: [
    { kind: 'phase', team: 'AAA', rows: 1, clips: 3, annotations: 3 },
    { kind: 'phase', team: 'BBB', rows: 1, clips: 2, annotations: 2 },
    { kind: 'player', team: 'AAA', rows: 1, clips: 2, annotations: 5 },
    { kind: 'event', team: 'BBB', rows: 1, clips: 1, annotations: 1 },
    { kind: 'event', team: null, rows: 1, clips: 1, annotations: 2 },
  ],
})

const lite = summary('lite.json', 10)
const full = summary('full.json', 70)

describe('FIFA timeline choice', () => {
  it('defaults to every row of the timeline with the most attributes', () => {
    expect(defaultTimelineChoice([lite, full], true)).toEqual({
      path: full.path,
      kinds: ['phase', 'player', 'event'],
      teams: ['AAA', 'BBB'],
    })
    expect(defaultTimelineChoice([], true)).toBeNull()
  })

  it('imports nothing by default while the video is not synchronized', () => {
    expect(defaultTimelineChoice([lite, full], false)?.path).toBeNull()
  })

  it('counts rows without a team code with the events whatever the teams', () => {
    expect(choiceCounts(full, ['AAA'])).toEqual({
      phase: 3,
      player: 5,
      event: 2,
    })
    expect(choiceCounts(full, [])).toEqual({ phase: 0, player: 0, event: 2 })
  })

  it('asks for no import when the choice would import nothing', () => {
    const choice: FifaTimelineChoice = {
      path: full.path,
      kinds: ['phase'],
      teams: [],
    }
    expect(timelineRequest([lite, full], choice)).toBeNull()
    expect(timelineRequest([lite, full], { ...choice, path: null })).toBeNull()
    expect(
      timelineRequest([lite, full], { ...choice, teams: ['BBB'] })
    ).toEqual({ path: full.path, kinds: ['phase'], teams: ['BBB'] })
  })
})

describe('FifaTimelineSelection', () => {
  const renderSelection = (
    choice: FifaTimelineChoice,
    overrides: { synchronized?: boolean; otherAnnotations?: number } = {}
  ) => {
    const onChange = vi.fn()
    render(
      <FifaTimelineSelection
        timelines={[lite, full]}
        choice={choice}
        onChange={onChange}
        synchronized={overrides.synchronized ?? true}
        otherAnnotations={overrides.otherAnnotations ?? 0}
      />
    )
    return onChange
  }

  it('shows the counts of the chosen rows and changes the choice', () => {
    const choice = defaultTimelineChoice([lite, full], true)!
    const onChange = renderSelection(choice)

    expect(
      screen.getByText('13 annotations of coder FIFA', { exact: false })
    ).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText(/Player actions/))
    expect(onChange).toHaveBeenLastCalledWith({
      ...choice,
      kinds: ['phase', 'event'],
    })
    fireEvent.click(screen.getByLabelText('BBB'))
    expect(onChange).toHaveBeenLastCalledWith({ ...choice, teams: ['AAA'] })
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: '' },
    })
    expect(onChange).toHaveBeenLastCalledWith({ ...choice, path: null })
  })

  it('warns when the video is not synchronized or other coders annotated', () => {
    renderSelection(
      { path: null, kinds: ['phase'], teams: ['AAA'] },
      { synchronized: false, otherAnnotations: 20 }
    )
    expect(
      screen.getByText(/does not seem to be synchronized/)
    ).toBeInTheDocument()
    // Nothing chosen: no counts, no warning about other coders' annotations.
    expect(screen.queryByText(/other coders/)).not.toBeInTheDocument()
  })

  it('warns that exports include other coders’ annotations', () => {
    renderSelection(defaultTimelineChoice([lite, full], true)!, {
      otherAnnotations: 20,
    })
    expect(
      screen.getByText(/already holds 20 annotations of other coders/)
    ).toBeInTheDocument()
  })
})
