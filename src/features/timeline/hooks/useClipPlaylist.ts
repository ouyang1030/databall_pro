import { useEffect } from 'react'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useClipPlaylistStore } from '../stores/clipPlaylistStore'
import { PLAYLIST_SLACK_SEC, playlistStep } from '../utils/clipPlaylist'

/**
 * Follows the playhead for the list of clips being played: the next
 * annotation once one has played to its end; the end of the list when the
 * user moves the playhead away, starts changing a tag, opens another project
 * or the video goes. Mounted by the Timeline, which ends the list when it
 * goes.
 */
export function useClipPlaylist() {
  useEffect(() => {
    const end = () => useClipPlaylistStore.getState().end()
    const unsubscribe = [
      usePlaybackStore.subscribe((state, previous) => {
        const playlist = useClipPlaylistStore.getState().playlist
        if (!playlist) return
        if (!state.isVideoLoaded) {
          end()
          return
        }
        if (
          state.currentFrame === previous.currentFrame &&
          state.isPlaying === previous.isPlaying
        )
          return
        const slack = Math.max(1, Math.round(state.fps * PLAYLIST_SLACK_SEC))
        const next = playlistStep(
          playlist.range,
          state.currentFrame,
          slack,
          state.isPlaying
        )
        if (next === 'next') useClipPlaylistStore.getState().step(1)
        else if (next === 'end') end()
      }),
      useAnnotationRetagStore.subscribe(state => {
        if (state.session) end()
      }),
      useProjectStore.subscribe((state, previous) => {
        if (
          state.currentProject?.id !== previous.currentProject?.id ||
          state.currentProject?.projectDir !==
            previous.currentProject?.projectDir
        )
          end()
      }),
    ]
    return () => {
      unsubscribe.forEach(fn => fn())
      end()
    }
  }, [])
}
