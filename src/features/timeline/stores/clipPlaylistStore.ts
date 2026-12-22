import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { playRange, type FrameRange } from '../utils/clipPlaylist'
import type { FifaRowKind } from '@/lib/bindings'
import type { MatrixColumn } from '../utils/qualifierMatrix'

/** The matrix number a list plays: a row, a source's or all; a column or all. */
export interface ClipPlaylistSource {
  row: { key: string; label: string } | { source: FifaRowKind | null } | null
  column: MatrixColumn | null
}

export interface ClipPlaylist {
  projectId: string
  source: ClipPlaylistSource
  /** Fixed when the number is clicked. */
  ids: string[]
  index: number
  /** The frames of the annotation being played. */
  range: FrameRange
}

interface ClipPlaylistState {
  playlist: ClipPlaylist | null
  /** Plays the annotations `ids`, in this order. */
  start: (projectId: string, source: ClipPlaylistSource, ids: string[]) => void
  /** Goes to the next or the previous annotation that still exists. */
  step: (direction: 1 | -1) => void
  /** Ends the list; with `pause`, the video pauses too. */
  end: (pause?: boolean) => void
}

type ListOf = Omit<ClipPlaylist, 'index' | 'range'>

/**
 * Plays the first annotation still there from `from` on in `direction`:
 * selects it, so the details and the qualifier buttons follow it, moves the
 * playhead to the start of its range and plays. The list is stored before the
 * seek, so the seek itself is not taken for the user moving away.
 */
function playFrom(
  set: (state: Partial<ClipPlaylistState>) => void,
  list: ListOf,
  from: number,
  direction: 1 | -1
): boolean {
  const { annotations, selectAnnotation } = useAnnotationStore.getState()
  for (
    let index = from;
    index >= 0 && index < list.ids.length;
    index += direction
  ) {
    const annotation = annotations.find(a => a.id === list.ids[index])
    if (!annotation) continue
    const playback = usePlaybackStore.getState()
    const range = playRange(
      annotation,
      playback.frameIndex,
      playback.totalFrames
    )
    set({ playlist: { ...list, index, range } })
    selectAnnotation(annotation.id)
    playback.seekToFrame(range.start)
    playback.requestPlayback(true)
    return true
  }
  return false
}

export const useClipPlaylistStore = create<ClipPlaylistState>()(
  devtools(
    (set, get) => ({
      playlist: null,

      start: (projectId, source, ids) => {
        if (!playFrom(set, { projectId, source, ids }, 0, 1))
          set({ playlist: null })
      },

      step: direction => {
        const playlist = get().playlist
        if (!playlist) return
        if (playFrom(set, playlist, playlist.index + direction, direction))
          return
        // Before the first one, play it again; after the last one, stop.
        if (direction === -1 && playFrom(set, playlist, playlist.index, 1))
          return
        get().end(true)
      },

      end: (pause = false) => {
        if (!get().playlist) return
        set({ playlist: null })
        if (pause) usePlaybackStore.getState().requestPlayback(false)
      },
    }),
    { name: 'clip-playlist-store' }
  )
)
