import { useEffect, useState } from 'react'

export interface VideoElementInfo {
  /** Intrinsic source dimensions, or null until metadata loads. Feeds detection
   *  normalization (pixel bboxes → [0,1]) and the calibration overlay. */
  videoSize: { width: number; height: number } | null
  /** Live paused state — the inline calibration editor only arms while paused
   *  (you can't sensibly drag pitch points on a moving frame). */
  videoPaused: boolean
}

/**
 * Track the mounted <video> element's intrinsic size + paused state via media
 * events. Extracted from `TelestrationPanel` so the panel body isn't carrying
 * two near-identical `addEventListener` effects; it just reads
 * `{ videoSize, videoPaused }`.
 */
export function useVideoElementInfo(
  videoEl: HTMLVideoElement | null
): VideoElementInfo {
  const [videoSize, setVideoSize] = useState<{
    width: number
    height: number
  } | null>(null)
  const [videoPaused, setVideoPaused] = useState(true)

  // Sync the element's intrinsic size into React state. The synchronous resets
  // mirror an external mutable object (the <video>) on element change — the
  // accepted exception to react-hooks/set-state-in-effect.
  useEffect(() => {
    if (!videoEl) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setVideoSize(null)
      return
    }
    const sync = () => {
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        setVideoSize({ width: videoEl.videoWidth, height: videoEl.videoHeight })
      }
    }
    sync()
    videoEl.addEventListener('loadedmetadata', sync)
    return () => videoEl.removeEventListener('loadedmetadata', sync)
  }, [videoEl])

  useEffect(() => {
    if (!videoEl) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setVideoPaused(true)
      return
    }
    const onPlay = () => setVideoPaused(false)
    const onPause = () => setVideoPaused(true)
    setVideoPaused(videoEl.paused)
    videoEl.addEventListener('play', onPlay)
    videoEl.addEventListener('pause', onPause)
    return () => {
      videoEl.removeEventListener('play', onPlay)
      videoEl.removeEventListener('pause', onPause)
    }
  }, [videoEl])

  return { videoSize, videoPaused }
}
