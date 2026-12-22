import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation, CodeButton, Qualifier } from '@/lib/bindings'
import type { MatrixWindowSnapshot } from '@/lib/cross-window-sync'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { useClipPlaylistStore } from '../stores/clipPlaylistStore'
import { useQualifierMatrixStore } from '../stores/qualifierMatrixStore'
import { createQualifierMatrixAuthority } from './qualifierMatrixAuthority'
import { NO_FILTER } from './timelineFilter'

function annotation(
  id: string,
  startFrame: number,
  qualifiers: Qualifier[]
): Annotation {
  return {
    id,
    projectId: 'p1',
    category: 'Build up',
    subcategory: null,
    label: id,
    startFrame,
    endFrame: startFrame + 60,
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

function qualifierButton(label: string, x: number): CodeButton {
  return {
    id: label,
    label,
    color: '#888888',
    x,
    y: 0,
    width: 10,
    height: 5,
    category: '',
    subcategory: null,
    parentId: null,
    shortcut: null,
    zIndex: 0,
    buttonType: 'qualifier',
    qualifierGroup: 'Outcome',
  }
}

const won = { group: 'Outcome', text: 'Won' }
const lost = { group: 'Outcome', text: 'Lost' }
const late = annotation('late', 900, [won])
const early = annotation('early', 300, [won])
const other = annotation('other', 600, [lost, { group: 'Player', text: '7' }])

let published: MatrixWindowSnapshot[]
let watchWindow: ReturnType<typeof vi.fn<() => void>>
let authority: ReturnType<typeof createQualifierMatrixAuthority>
const last = () => published[published.length - 1]

beforeEach(() => {
  published = []
  watchWindow = vi.fn<() => void>()
  authority = createQualifierMatrixAuthority({
    publish: snapshot => published.push(snapshot),
    watchWindow,
  })
  useAnnotationStore.setState({
    annotations: [late, early, other],
    selectedAnnotationId: null,
  })
  useQualifierMatrixStore.setState({
    windowOpen: false,
    source: {
      projectId: 'p1',
      projectName: 'Match',
      groups: [
        { key: 'Build up', label: 'Build up', items: [late, early, other] },
      ],
      rows: {
        fifa: null,
        teams: null,
        legacyFifa: false,
        mode: 'category',
        canSwitch: true,
      },
      filter: NO_FILTER,
    },
  })
  useClipPlaylistStore.setState({ playlist: null })
  useUIStore.setState({
    timelineMatrixHiddenGroups: {},
    timelineGroupingModes: {},
  })
  useCodeWindowStore.setState({
    layout: {
      version: '1.0',
      buttons: [qualifierButton('Won', 0), qualifierButton('Lost', 20)],
    },
  })
  usePlaybackStore.setState({
    isVideoLoaded: true,
    totalFrames: 3000,
    frameIndex: null,
    fps: 30,
    playRequest: null,
  })
  useAnnotationRetagStore.setState({ session: null })
})

describe('qualifier matrix authority', () => {
  it('sends nothing until the Matrix window asks', () => {
    authority.broadcast()
    expect(published).toEqual([])
    authority.handle({ kind: 'snapshot' })
    expect(watchWindow).toHaveBeenCalledOnce()
    expect(last()).toMatchObject({
      sequence: 1,
      project: { id: 'p1', name: 'Match' },
      blocked: null,
      playlist: null,
    })
    // Ordered by the Code Window's buttons: Won before Lost.
    expect(last()?.matrix?.columns).toEqual([
      won,
      lost,
      { group: 'Player', text: '7' },
    ])
    expect(last()?.matrix?.sections[0]?.rows[0]?.counts).toEqual([2, 1, 1])
  })

  it('sends again only when something changed', () => {
    authority.handle({ kind: 'snapshot' })
    authority.broadcast()
    expect(published).toHaveLength(1)
    useUIStore.getState().setTimelineMatrixHiddenGroups('p1', ['Player'])
    authority.broadcast()
    expect(published).toHaveLength(2)
    expect(last()?.sequence).toBe(2)
    expect(last()?.matrix?.columns).toEqual([won, lost])
  })

  it('plays the annotations behind a number in order of their start', () => {
    authority.handle({ kind: 'snapshot' })
    authority.handle({
      kind: 'play',
      projectId: 'p1',
      row: 'Build up',
      column: won,
    })
    expect(useClipPlaylistStore.getState().playlist).toMatchObject({
      ids: ['early', 'late'],
      index: 0,
      source: { row: { key: 'Build up', label: 'Build up' }, column: won },
    })
    expect(useAnnotationStore.getState().selectedAnnotationId).toBe('early')
    expect(last()?.playlist).toEqual({
      row: { key: 'Build up', label: 'Build up' },
      column: won,
      index: 0,
      count: 2,
    })
    authority.handle({ kind: 'playlist', projectId: 'p1', action: 'next' })
    expect(useAnnotationStore.getState().selectedAnnotationId).toBe('late')
    authority.handle({ kind: 'playlist', projectId: 'p1', action: 'close' })
    expect(useClipPlaylistStore.getState().playlist).toBeNull()
  })

  it('plays the annotations of one source from its total row', () => {
    const fifa: Annotation = {
      ...annotation('fifa', 100, [won]),
      coderId: 'FIFA',
      schemeVersion: 'FIFA-phase-v2',
    }
    useAnnotationStore.setState({ annotations: [late, early, other, fifa] })
    useQualifierMatrixStore.setState(state => ({
      source: state.source && {
        ...state.source,
        groups: [
          ...state.source.groups,
          { key: 'FIFA:phase:PRESS', label: 'PRESS', items: [fifa] },
        ],
      },
    }))
    authority.handle({
      kind: 'play',
      projectId: 'p1',
      row: { source: null },
      column: won,
    })
    expect(useClipPlaylistStore.getState().playlist?.ids).toEqual([
      'early',
      'late',
    ])
    expect(last()?.playlist).toMatchObject({ row: { source: null }, count: 2 })
  })

  it('plays nothing without a video or during a tag change', () => {
    usePlaybackStore.setState({ isVideoLoaded: false })
    authority.handle({ kind: 'play', projectId: 'p1', row: null, column: null })
    expect(useClipPlaylistStore.getState().playlist).toBeNull()
    expect(last()?.blocked).toBe('noVideo')

    usePlaybackStore.setState({ isVideoLoaded: true })
    useAnnotationRetagStore.setState({ session: { id: 's' } as never })
    authority.handle({ kind: 'play', projectId: 'p1', row: null, column: null })
    expect(useClipPlaylistStore.getState().playlist).toBeNull()
    expect(last()?.blocked).toBe('retag')
  })

  it('changes the main window’s rows and hidden groups for the open project only', () => {
    authority.handle({ kind: 'grouping', projectId: 'p1', mode: 'subcategory' })
    expect(useUIStore.getState().timelineGroupingModes).toEqual({
      p1: 'subcategory',
    })
    authority.handle({
      kind: 'hiddenGroups',
      projectId: 'p2',
      groups: ['Player'],
    })
    expect(useUIStore.getState().timelineMatrixHiddenGroups).toEqual({})
    authority.handle({
      kind: 'hiddenGroups',
      projectId: 'p1',
      groups: [null],
    })
    expect(useUIStore.getState().timelineMatrixHiddenGroups).toEqual({
      p1: [null],
    })
  })

  const showFifaRows = (canSwitch: boolean) =>
    useQualifierMatrixStore.setState(state => ({
      source: state.source && {
        ...state.source,
        rows: {
          fifa: { kind: 'phase', rows: { phase: 2, event: 1, player: 0 } },
          teams: { team: 'away', names: {} },
          legacyFifa: false,
          mode: 'category',
          canSwitch,
        },
      },
    }))

  it('groups the other coders’ rows beside FIFA’s only when they can switch', () => {
    showFifaRows(false)
    authority.handle({ kind: 'grouping', projectId: 'p1', mode: 'subcategory' })
    expect(useUIStore.getState().timelineGroupingModes).toEqual({})
    showFifaRows(true)
    authority.handle({ kind: 'grouping', projectId: 'p1', mode: 'subcategory' })
    expect(useUIStore.getState().timelineGroupingModes).toEqual({
      p1: 'subcategory',
    })
  })

  it('keeps the FIFA choice it does not change', () => {
    showFifaRows(false)
    authority.handle({
      kind: 'filter',
      projectId: 'p1',
      change: { kind: 'event' },
    })
    expect(useUIStore.getState().timelineFifaFilters.p1).toEqual({
      kind: 'event',
      team: 'away',
    })
  })

  it('changes the team without FIFA rows, and nothing without a team choice', () => {
    useUIStore.setState({ timelineFifaFilters: {} })
    authority.handle({
      kind: 'filter',
      projectId: 'p1',
      change: { team: 'home' },
    })
    expect(useUIStore.getState().timelineFifaFilters.p1).toBeUndefined()
    useQualifierMatrixStore.setState(state => ({
      source: state.source && {
        ...state.source,
        rows: { ...state.source.rows, teams: { team: 'all', names: {} } },
      },
    }))
    authority.handle({
      kind: 'filter',
      projectId: 'p1',
      change: { team: 'home' },
    })
    expect(useUIStore.getState().timelineFifaFilters.p1).toEqual({
      kind: 'phase',
      team: 'home',
    })
  })

  it('tells the Matrix window when no project is open', () => {
    useQualifierMatrixStore.setState({ source: null })
    authority.handle({ kind: 'snapshot' })
    expect(last()).toMatchObject({ project: null, matrix: null, rows: null })
  })
})
