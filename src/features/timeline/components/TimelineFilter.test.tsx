import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Annotation, Qualifier } from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { useClipPlaylistStore } from '../stores/clipPlaylistStore'
import { useQualifierMatrixStore } from '../stores/qualifierMatrixStore'
import { NO_FILTER } from '../utils/timelineFilter'
import { TimelinePanel } from './TimelinePanel'

function annotation(
  id: string,
  category: string,
  startFrame: number,
  qualifiers: Qualifier[]
): Annotation {
  return {
    id,
    projectId: 'p1',
    category,
    subcategory: null,
    label: `Clip ${id}`,
    startFrame,
    endFrame: startFrame + 90,
    coderId: 'user',
    schemeVersion: 'codewindow-1.0',
    notes: null,
    qualifiers,
    team: null,
    clipPath: null,
    createdAt: '',
    updatedAt: '',
  }
}

const won = { group: 'Outcome', text: 'Won' }

beforeEach(() => {
  useUIStore.setState({ timelineFilters: {} })
  usePlaybackStore.setState({
    duration: 100,
    isVideoLoaded: true,
    currentFrame: 0,
    fps: 30,
    totalFrames: 3000,
    frameIndex: null,
  })
  useProjectStore.setState({
    currentProject: { id: 'p1', name: 'Match', projectDir: '/tmp/p1' } as never,
  })
  useAnnotationStore.setState({
    annotations: [
      annotation('a', 'Build up', 0, [won]),
      annotation('b', 'Build up', 300, [{ group: 'Outcome', text: 'Lost' }]),
      annotation('c', 'Press', 600, []),
    ],
    selectedAnnotationId: null,
  })
  useCodeWindowStore.setState({ layout: null, pendingAnnotationId: null })
})

/** `open` opens the first code before choosing. */
async function choose(name: string, open = false) {
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: /Find and filter/ }))
  if (open) await user.keyboard('{ArrowRight}')
  await user.click(await screen.findByRole('option', { name }))
  await user.keyboard('{Escape}')
}

const shownClips = () =>
  [...document.querySelectorAll<HTMLElement>('[data-annotation-id]')].map(
    clip => clip.dataset.annotationId
  )
const matrixIds = () =>
  useQualifierMatrixStore
    .getState()
    .source?.groups.flatMap(group => group.items.map(item => item.id))

describe('Timeline filter', () => {
  it('shows only the annotations carrying a chosen qualifier', async () => {
    render(<TimelinePanel />)
    expect(shownClips()).toEqual(['a', 'b', 'c'])
    await choose('Won')
    expect(shownClips()).toEqual(['a'])
    expect(screen.queryByText('Press')).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Find and filter, 1 chosen' })
    ).toBeVisible()
    expect(matrixIds()).toEqual(['a'])
  })

  it("shows the annotations without a group's qualifier on its none", async () => {
    render(<TimelinePanel />)
    await choose('(None)')
    expect(shownClips()).toEqual(['c'])
  })

  it('keeps drawing the selected annotation without counting it', async () => {
    render(<TimelinePanel />)
    await choose('Won')
    act(() => useAnnotationStore.getState().selectAnnotation('b'))
    expect(shownClips()).toEqual(['a', 'b'])
    expect(matrixIds()).toEqual(['a'])
  })

  it('says when nothing matches and clears the filter', async () => {
    const user = userEvent.setup()
    render(<TimelinePanel />)
    await choose('Won')
    act(() =>
      useAnnotationStore.setState({
        annotations: [annotation('c', 'Press', 600, [])],
      })
    )
    expect(screen.getByText('No annotation matches the filter')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Clear filter' }))
    expect(shownClips()).toEqual(['c'])
  })

  it('keeps the filter with its project', async () => {
    render(<TimelinePanel />)
    await choose('Won')
    act(() => {
      useProjectStore.setState({
        currentProject: {
          id: 'p2',
          name: 'Other',
          projectDir: '/tmp/p2',
        } as never,
      })
      useAnnotationStore.setState({
        annotations: [
          { ...annotation('d', 'Build up', 0, []), projectId: 'p2' },
        ],
      })
    })
    expect(shownClips()).toEqual(['d'])
    expect(
      screen.getByRole('button', { name: 'Find and filter' })
    ).toBeVisible()
    expect(useUIStore.getState().timelineFilters.p1?.qualifiers).toEqual([won])
  })

  it('shows only the annotations of a chosen code', async () => {
    render(<TimelinePanel />)
    await choose('Clip b', true)
    expect(shownClips()).toEqual(['b'])
    expect(matrixIds()).toEqual(['b'])
    await choose('Press')
    expect(shownClips()).toEqual(['b', 'c'])
  })

  it('offers only the qualifiers of the chosen codes', async () => {
    const user = userEvent.setup()
    render(<TimelinePanel />)
    await user.click(screen.getByRole('button', { name: 'Find and filter' }))
    await user.keyboard('{ArrowRight}')
    await user.click(await screen.findByRole('option', { name: 'Clip a' }))
    expect(screen.getByRole('option', { name: 'Won' })).toBeVisible()
    expect(screen.queryByRole('option', { name: 'Lost' })).toBeNull()
    expect(screen.getByText('1 of 3 shown')).toBeVisible()
  })

  it('names the filter above the rows and undoes it part by part', async () => {
    const user = userEvent.setup()
    render(<TimelinePanel />)
    expect(screen.queryByRole('group', { name: 'Filtered:' })).toBeNull()
    await choose('Build up')
    await choose('Won')
    expect(shownClips()).toEqual(['a'])
    await user.click(
      screen.getByRole('button', { name: 'Remove Outcome: Won' })
    )
    expect(shownClips()).toEqual(['a', 'b'])
    expect(screen.queryByRole('button', { name: /^Clear/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: /^Find and filter/ }))
    await user.click(screen.getByRole('button', { name: 'Clear filter' }))
    expect(shownClips()).toEqual(['a', 'b', 'c'])
  })

  it('hands the matrix its rows and row control', () => {
    render(<TimelinePanel />)
    expect(useQualifierMatrixStore.getState().source).toMatchObject({
      projectId: 'p1',
      projectName: 'Match',
      rows: {
        legacyFifa: false,
        mode: 'category',
        canSwitch: false,
      },
      filter: NO_FILTER,
      options: { kinds: [], sources: [null], shown: 3, total: 3 },
    })
    expect(
      useQualifierMatrixStore.getState().source?.groups.map(group => group.key)
    ).toEqual(['Build up', 'Press'])
  })
})

describe('Timeline clip list', () => {
  it('shows the list a matrix number plays and steers it', async () => {
    const user = userEvent.setup()
    render(<TimelinePanel />)
    act(() =>
      useClipPlaylistStore
        .getState()
        .start(
          'p1',
          { row: { key: 'Build up', label: 'Build up' }, column: won },
          ['a', 'b']
        )
    )
    expect(screen.getByText('Build up · Outcome: Won')).toBeVisible()
    expect(screen.getByText('1 / 2')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Next annotation' }))
    expect(screen.getByText('2 / 2')).toBeVisible()
    expect(useAnnotationStore.getState().selectedAnnotationId).toBe('b')
    await user.click(screen.getByRole('button', { name: 'Stop the list' }))
    expect(screen.queryByText('2 / 2')).toBeNull()
  })
})
