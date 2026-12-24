import { useEffect, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { commands } from '@/lib/tauri-bindings'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import type { VideoClip } from '../utils/videoClips'

/** Past a clip's end by this much, the user moved the playhead. */
const SLACK_SEC = 1

interface ClipPreviewProps {
  video: RefObject<HTMLVideoElement | null>
  videoPath: string
  clips: VideoClip[]
  /** The one it is at; one that is not among `clips` plays alone. */
  clip: VideoClip | undefined
  onPlay: (clip: VideoClip) => void
}

/** The clips one after another, from the project's video itself. */
export function ClipPreview({
  video,
  videoPath,
  clips,
  clip,
  onPlay,
}: ClipPreviewProps) {
  const { t } = useTranslation()
  const revision = usePlaybackStore(state => state.videoRevision)
  const [url, setUrl] = useState<string>()
  const [hasFailed, setHasFailed] = useState(false)
  const position = clip ? clips.indexOf(clip) : -1
  const next = position < 0 ? undefined : clips[position + 1]

  useEffect(() => {
    let isCurrent = true
    void commands
      .getMediaUrl(videoPath)
      .then(result => {
        if (!isCurrent) return
        if (result.status === 'error') return setHasFailed(true)
        const separator = result.data.includes('?') ? '&' : '?'
        setHasFailed(false)
        setUrl(`${result.data}${separator}revision=${revision}`)
      })
      .catch(() => {
        if (isCurrent) setHasFailed(true)
      })
    return () => {
      isCurrent = false
    }
  }, [videoPath, revision])

  if (hasFailed)
    return (
      <p className="text-xs text-destructive">
        {t('video.panel.failedToLoad')}
      </p>
    )
  return (
    <section
      className="grid content-start gap-1"
      aria-label={t('export.video.preview')}
    >
      <video
        ref={video}
        className="aspect-video w-full rounded-md bg-black"
        src={url}
        controls
        muted
        playsInline
        preload="metadata"
        onLoadedMetadata={e => {
          if (clip) e.currentTarget.currentTime = clip.start
        }}
        onPlay={e => {
          const element = e.currentTarget
          if (!clip) return element.pause()
          const playback = usePlaybackStore.getState()
          if (playback.isPlaying) playback.requestPlayback(false)
          if (
            element.currentTime < clip.start ||
            element.currentTime >= clip.end
          )
            element.currentTime = clip.start
        }}
        onTimeUpdate={e => {
          const element = e.currentTarget
          if (element.paused || element.seeking) return
          const time = element.currentTime
          if (
            !clip ||
            time < clip.start - SLACK_SEC ||
            time > clip.end + SLACK_SEC
          )
            element.pause()
          else if (time >= clip.end - 0.01) {
            if (next) onPlay(next)
            else element.pause()
          }
        }}
        // A clip that ends with the video: it has paused by itself.
        onEnded={e => {
          if (
            clip &&
            next &&
            e.currentTarget.currentTime <= clip.end + SLACK_SEC
          )
            onPlay(next)
        }}
        onError={() => setHasFailed(true)}
      />
      <p className="text-end text-xs tabular-nums text-muted-foreground">
        {position + 1} / {clips.length}
      </p>
    </section>
  )
}
