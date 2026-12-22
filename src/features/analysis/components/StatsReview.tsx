import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink, ListVideo } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { commands } from '@/lib/tauri-bindings'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useClipPlaylistStore } from '@/features/timeline/stores/clipPlaylistStore'
import { frameOfTime } from '@/features/vfx/lib/frameNav'
import { previewRange, type Moment } from '../utils/stats'

function timeLabel(seconds: number) {
  const n = Math.floor(Math.abs(seconds))
  return (
    (seconds < 0 ? '−' : '') +
    Math.floor(n / 60) +
    ':' +
    String(n % 60).padStart(2, '0')
  )
}

interface Props {
  title: string
  moments: Moment[]
  onJump: () => void
  /** The moment shown, for a caller with a list of its own. */
  selected?: number
  onSelect?: (index: number) => void
}

export function StatsReview({
  title,
  moments,
  onJump,
  selected,
  onSelect,
}: Props) {
  const { t } = useTranslation()
  const path = useProjectStore(s => s.currentProject?.videoPath)
  const revision = usePlaybackStore(s => s.videoRevision)
  const loaded = usePlaybackStore(s => s.isVideoLoaded)
  const duration = usePlaybackStore(s => s.duration)
  const [url, setUrl] = useState<string>()
  const [failed, setFailed] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  const pendingPlay = useRef<number | null>(null)
  const [own, setOwn] = useState(0)
  const current = selected ?? own
  const setCurrent = onSelect ?? setOwn
  const shown = useRef(selected)
  const [continuous, setContinuous] = useState(false)
  const [length, setLength] = useState(duration)
  const clips = moments.map(m => previewRange(m, length))
  const active = clips[current]
  const moment = moments[current]
  useEffect(() => {
    if (!path) return
    let cancelled = false
    void commands
      .getMediaUrl(path)
      .then(result => {
        if (cancelled) return
        if (result.status === 'ok')
          setUrl(
            result.data +
              (result.data.includes('?') ? '&' : '?') +
              'revision=' +
              revision
          )
        else setFailed(true)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [path, revision])

  // Release the previous preview when a different sector or link takes over.
  useEffect(() => {
    const el = video.current
    return () => {
      if (el && !el.paused) el.pause()
    }
  }, [url])

  const play = (i: number) => {
    const el = video.current
    const clip = clips[i]
    shown.current = i
    if (!clip) {
      el?.pause()
      return
    }
    setCurrent(i)
    if (!el || el.readyState < 1) {
      pendingPlay.current = i
      return
    }
    pendingPlay.current = null
    el.currentTime = clip.start
    void el.play().catch((error: Error) => {
      if (error.name !== 'AbortError') setContinuous(false)
    })
  }
  // A choice in the caller's list or map plays like one in the list here.
  useEffect(() => {
    if (selected !== undefined && selected !== shown.current) play(selected)
  })
  const finish = (el: HTMLVideoElement) => {
    if (!active || el.seeking || el.currentTime < active.end - 0.01) return
    const next = continuous
      ? clips.findIndex((clip, i) => i > current && clip !== null)
      : -1
    if (next >= 0) play(next)
    else el.pause()
  }
  const jump = () => {
    if (!moment || !active) return
    const playback = usePlaybackStore.getState()
    const index = playback.frameIndex ?? {
      fps: playback.fps,
      count: 0,
      ptsMs: [],
    }
    // A running timeline playlist could interpret this seek as its next cue.
    useClipPlaylistStore.getState().end()
    playback.requestPlayback(false)
    // Absorb rate-only rounding at frame boundaries until the PTS index loads.
    const time = moment.start + (index.ptsMs.length ? 0 : 1e-6)
    playback.seekToFrame(moment.startFrame ?? frameOfTime(index, time))
    onJump()
  }
  return (
    <section
      className="min-w-0 space-y-2"
      aria-label={t('analysis.stats.review')}
    >
      <div className="flex items-start gap-2 text-sm font-medium">
        <ListVideo className="mt-0.5 size-4 shrink-0" />
        <span className="flex-1">{title}</span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {current + 1} / {moments.length}
        </span>
      </div>
      {path && !failed && url && (
        <video
          ref={video}
          className="w-full aspect-video rounded-md bg-black"
          src={url}
          controls
          muted
          playsInline
          preload="metadata"
          aria-label={t('analysis.stats.review')}
          onLoadedMetadata={e => {
            const el = e.currentTarget
            if (Number.isFinite(el.duration)) setLength(el.duration)
            const first =
              onSelect || (moment && previewRange(moment, el.duration))
                ? current
                : moments.findIndex(m => previewRange(m, el.duration) !== null)
            const item = moments[first]
            if (item && previewRange(item, el.duration)) {
              setCurrent(first)
              if (pendingPlay.current === first) play(first)
              else el.currentTime = previewRange(item, el.duration)?.start ?? 0
            }
          }}
          onPlay={e => {
            if (!active) {
              e.currentTarget.pause()
              return
            }
            const playback = usePlaybackStore.getState()
            if (playback.isPlaying) playback.requestPlayback(false)
            if (
              e.currentTarget.currentTime >= active.end ||
              e.currentTarget.currentTime < active.start
            )
              e.currentTarget.currentTime = active.start
          }}
          onTimeUpdate={e => {
            if (!e.currentTarget.paused) finish(e.currentTarget)
          }}
          onEnded={e => finish(e.currentTarget)}
          onError={() => setFailed(true)}
        />
      )}
      {failed && (
        <p className="text-xs text-destructive">
          {t('video.panel.failedToLoad')}
        </p>
      )}
      {(!path || !(onSelect ? active : clips.some(Boolean))) && (
        <p className="text-xs text-muted-foreground">
          {t('analysis.stats.noVideo')}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {url && !failed && (
          <label className="flex gap-2 items-center text-xs">
            <input
              type="checkbox"
              checked={continuous}
              onChange={e => setContinuous(e.target.checked)}
            />
            {t('analysis.stats.continuous')}
          </label>
        )}
        <Button
          variant="outline"
          size="sm"
          disabled={!path || !loaded || !active}
          onClick={jump}
        >
          <ExternalLink className="size-3.5" />
          {t('analysis.stats.jump')}
        </Button>
      </div>
      {!onSelect && (
        <div className="max-h-44 overflow-y-auto divide-y divide-border">
          {moments.map((m, i) => (
            <button
              type="button"
              key={i}
              disabled={!clips[i] || !path}
              aria-current={current === i}
              onClick={() => play(i)}
              className="flex w-full items-baseline gap-2 rounded-sm py-2 px-1 text-start text-xs hover:bg-panel-hover aria-current:bg-panel-raised disabled:opacity-60"
            >
              <span className="font-mono tabular-nums text-muted-foreground">
                {timeLabel(m.start)}
              </span>
              <span className="min-w-0 flex-1 truncate" title={m.caption}>
                {m.caption}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}
