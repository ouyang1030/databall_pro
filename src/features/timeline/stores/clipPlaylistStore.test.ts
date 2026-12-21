import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Annotation } from '@/lib/bindings'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useClipPlaylist } from '../hooks/useClipPlaylist'
import { useClipPlaylistStore } from './clipPlaylistStore'

function annotation(
  id: string,
  startFrame: number,
  endFrame: number | null
): Annotation {
  return {
    id,
    projectId: 'p1',
    category: 'Attacking',
    subcategory: null,
    label: id,
    startFrame,
    endFrame,
    coderId: 'user',
    schemeVersion: 'codewindow-1.0',
    notes: null,
    qualifiers: [],
    team: null,
    clipPath: null,
    createdAt: '',
    updatedAt: '',
  }
}

const source = {
  row: { key: 'Build up', label: 'Build up' },
  column: { group: 'Outcome', text: 'Won' },
}
const start = () =>
  useClipPlaylistStore.getState().start('p1', source, ['a', 'b', 'c'])
const current = () => {
  const playlist = useClipPlaylistStore.getState().playlist
  return playlist ? playlist.ids[playlist.index] : null
}
/** The playhead as the player reports it while playing. */
const playTo = (frame: number) =>
  act(() => usePlaybackStore.setState({ currentFrame: frame, isPlaying: true }))

beforeEach(() => {
  useClipPlaylistStore.setState({ playlist: null })
  useAnnotationStore.setState({
    annotations: [
      annotation('a', 300, 420),
      annotation('b', 900, 1200),
      annotation('c', 1500, null),
    ],
    selectedAnnotationId: null,
  })
  usePlaybackStore.setState({
    currentFrame: 0,
    isPlaying: false,
    fps: 30,
    totalFrames: 3000,
    frameIndex: null,
    isVideoLoaded: true,
    seekTrigger: null,
    playRequest: null,
  })
  useAnnotationRetagStore.setState({ session: null })
  useProjectStore.setState({
    currentProject: { id: 'p1', projectDir: '/tmp/p1' } as never,
  })
})

describe('clip playlist store', () => {
  it('selects the first annotation, moves to its start and plays', () => {
    start()
    expect(useClipPlaylistStore.getState().playlist).toMatchObject({
      index: 0,
      range: { start: 300, end: 420 },
    })
    expect(useAnnotationStore.getState().selectedAnnotationId).toBe('a')
    expect(usePlaybackStore.getState().seekTrigger?.frame).toBe(300)
    expect(usePlaybackStore.getState().playRequest?.playing).toBe(true)
  })

  it('skips deleted annotations, plays a point 3 s either side, stops after the last', () => {
    start()
    useAnnotationStore.setState({
      annotations: [annotation('a', 300, 420), annotation('c', 1500, null)],
    })
    useClipPlaylistStore.getState().step(1)
    expect(current()).toBe('c')
    expect(useClipPlaylistStore.getState().playlist?.range).toEqual({
      start: 1410,
      end: 1590,
    })
    useClipPlaylistStore.getState().step(1)
    expect(useClipPlaylistStore.getState().playlist).toBeNull()
    expect(usePlaybackStore.getState().playRequest?.playing).toBe(false)
  })

  it('plays the first one again before it', () => {
    start()
    useClipPlaylistStore.getState().step(-1)
    expect(current()).toBe('a')
    useClipPlaylistStore.getState().step(1)
    useClipPlaylistStore.getState().step(-1)
    expect(current()).toBe('a')
  })

  it('ends without pausing unless asked', () => {
    start()
    const request = usePlaybackStore.getState().playRequest
    useClipPlaylistStore.getState().end()
    expect(useClipPlaylistStore.getState().playlist).toBeNull()
    expect(usePlaybackStore.getState().playRequest).toBe(request)
  })
})

describe('following the playhead', () => {
  beforeEach(() => {
    renderHook(() => useClipPlaylist())
  })

  it('goes to the next annotation at the end of one and pauses after the last', () => {
    act(start)
    playTo(360)
    expect(current()).toBe('a')
    playTo(420)
    expect(current()).toBe('b')
    expect(usePlaybackStore.getState().currentFrame).toBe(900)
    playTo(1200)
    expect(current()).toBe('c')
    playTo(1590)
    expect(useClipPlaylistStore.getState().playlist).toBeNull()
    expect(usePlaybackStore.getState().playRequest?.playing).toBe(false)
  })

  it('goes on after a pause and ends when the user moves away', () => {
    act(start)
    playTo(360)
    act(() => usePlaybackStore.setState({ isPlaying: false }))
    act(() => usePlaybackStore.setState({ isPlaying: true }))
    expect(current()).toBe('a')
    // J and L move a few frames within the annotation.
    act(() => usePlaybackStore.getState().seekToFrame(350))
    expect(current()).toBe('a')
    const request = usePlaybackStore.getState().playRequest
    act(() => usePlaybackStore.getState().seekToFrame(2000))
    expect(useClipPlaylistStore.getState().playlist).toBeNull()
    expect(usePlaybackStore.getState().playRequest).toBe(request)
  })

  it('ends when a tag change starts, the project changes or the video goes', () => {
    act(start)
    act(() =>
      useAnnotationRetagStore.setState({ session: { id: 's' } as never })
    )
    expect(useClipPlaylistStore.getState().playlist).toBeNull()

    act(() => useAnnotationRetagStore.setState({ session: null }))
    act(start)
    act(() =>
      useProjectStore.setState({
        currentProject: { id: 'p2', projectDir: '/tmp/p2' } as never,
      })
    )
    expect(useClipPlaylistStore.getState().playlist).toBeNull()

    act(start)
    act(() => usePlaybackStore.setState({ isVideoLoaded: false }))
    expect(useClipPlaylistStore.getState().playlist).toBeNull()
  })
})
