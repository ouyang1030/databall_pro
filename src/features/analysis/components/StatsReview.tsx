import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { ExternalLink } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { commands } from '@/lib/tauri-bindings'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useClipPlaylistStore } from '@/features/timeline/stores/clipPlaylistStore'
import { frameOfTime } from '@/features/vfx/lib/frameNav'
import { clockLabel, previewRange, type Moment } from '../utils/stats'

interface Props {
  moments: Moment[]
  onJump: () => void
  /** The moment chosen, for a caller that shows it elsewhere too. */
  selected?: number
  onSelect?: (index: number) => void
  /** The video beside the list, not below it. */
  isWide?: boolean
  /** Between the list and the video. */
  children?: ReactNode
}

/** The moments behind a number: a list, and the video of the one chosen. */
export function StatsReview({
  moments,
  onJump,
  selected,
  onSelect,
  isWide = false,
  children,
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
  const unplayable = clips.filter(clip => !clip).length
  const isPlayable = !!path && unplayable < clips.length
  useEffect(() => {
    if (!path) return
    let cancelled = false
    void commands
      .getMediaUrl(path)
      .then(result => {
        if (cancelled) return
        if (result.status === 'ok') {
          setFailed(false)
          setUrl(
            result.data +
              (result.data.includes('?') ? '&' : '?') +
              'revision=' +
              revision
          )
        } else setFailed(true)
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
    setCurrent(i)
    if (!clip) {
      pendingPlay.current = null
      el?.pause()
      return
    }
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
  // A choice on the caller's map plays like one in the list here.
  useEffect(() => {
    if (selected !== undefined && selected !== shown.current) play(selected)
  })
  // One chosen on a map can lie far down the list.
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current
      ?.querySelector('[aria-current="true"]')
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [selected])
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
      className={cn(
        'grid min-w-0 items-start text-xs',
        isWide ? 'grid-cols-2 gap-4' : 'gap-2'
      )}
      aria-label={t('analysis.stats.review')}
    >
      <div
        ref={list}
        className="max-h-[min(14rem,20vh)] divide-y divide-border overflow-y-auto rounded border border-border"
      >
        {moments.map(({ start, clock, caption, tag }, i) => (
          <button
            type="button"
            key={i}
            aria-current={current === i}
            onClick={() => play(i)}
            className="flex w-full items-baseline gap-2 px-2 py-1.5 text-start hover:bg-panel-hover aria-current:bg-primary/15"
          >
            <span className="min-w-12 shrink-0 font-mono tabular-nums text-muted-foreground">
              {clock ?? clockLabel(start)}
            </span>{' '}
            <span className="min-w-0 flex-1 truncate" title={caption}>
              {caption}
            </span>{' '}
            {tag && <span style={{ color: tag.color }}>{tag.text}</span>}
          </button>
        ))}
      </div>
      <div className="min-w-0 space-y-2">
        {children}
        {isPlayable && !failed && url && (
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
                  : moments.findIndex(
                      m => previewRange(m, el.duration) !== null
                    )
              const item = moments[first]
              if (item && previewRange(item, el.duration)) {
                setOwn(first)
                if (pendingPlay.current === first) play(first)
                else
                  el.currentTime = previewRange(item, el.duration)?.start ?? 0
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
          <p className="text-destructive">{t('video.panel.failedToLoad')}</p>
        )}
        {(!path || !active) && (
          <p className="text-muted-foreground">{t('analysis.stats.noVideo')}</p>
        )}
        {isPlayable && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {url && !failed && (
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={continuous}
                  onChange={e => setContinuous(e.target.checked)}
                />
                {t('analysis.stats.continuous')}
              </label>
            )}
            <span className="tabular-nums text-muted-foreground">
              {current + 1} / {moments.length}
            </span>
            <Button
              variant="outline"
              size="sm"
              disabled={!loaded || !active}
              onClick={jump}
            >
              <ExternalLink className="size-3.5" />
              {t('analysis.stats.jump')}
            </Button>
          </div>
        )}
        {isPlayable && unplayable > 0 && (
          <p className="text-muted-foreground">
            {t('analysis.explorer.unplayable', { n: unplayable })}
          </p>
        )}
      </div>
    </section>
  )
}
