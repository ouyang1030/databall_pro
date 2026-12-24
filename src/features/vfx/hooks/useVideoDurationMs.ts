import { useSyncExternalStore } from 'react'

const noop = () => undefined

/** Length of the loaded video; null until its metadata is there. */
export function useVideoDurationMs(
  video: HTMLVideoElement | null
): number | null {
  return useSyncExternalStore(
    callback => {
      if (!video) return noop
      video.addEventListener('loadedmetadata', callback)
      video.addEventListener('durationchange', callback)
      return () => {
        video.removeEventListener('loadedmetadata', callback)
        video.removeEventListener('durationchange', callback)
      }
    },
    () => {
      if (!video) return null
      return Number.isFinite(video.duration) ? video.duration * 1000 : null
    },
    () => null
  )
}
