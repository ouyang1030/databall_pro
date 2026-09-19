import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Pause,
  Play,
  SkipBack,
  SkipForward,
  StepBack,
  StepForward,
  Volume2,
  VolumeX,
} from 'lucide-react'

import { cn } from '@/lib/utils'
import type { FrameIndex } from '@/lib/bindings'
import { adjacentFrameTime } from '@/features/vfx/lib/frameNav'
import {
  cancelThumbnailPrefetch,
  nearestCachedThumbnail,
  prefetchThumbnails,
  thumbnailStripTimesMs,
} from '@/features/vfx/lib/frameThumbnail'

interface VideoPlaybackBarProps {
  video: HTMLVideoElement | null
  /** Per-frame PTS index for exact frame stepping. `null` while it builds —
   *  stepping falls back to the clip's fps (or 30 fps) via `frameNav`. */
  frameIndex?: FrameIndex | null
}

const SEEK_JUMP_SEC = 10
const SPEED_OPTIONS = [0.25, 0.5, 1, 1.5, 2] as const
const ignorePlaybackError = () => undefined

/**
 * LiveTagPro-style playback bar mounted below the video frame. Replaces the
 * native HTMLVideoElement controls (which are overlaid + Safari-styled).
 *
 *   |◀  ◀f  ▶  f▶  ▶|  ─────●─────  🔊  00:00 / 00:20  1×
 *
 * Imperatively drives the supplied <video> element and subscribes to its
 * events so the React state stays in sync without polling.
 */
export function VideoPlaybackBar({
  video,
  frameIndex = null,
}: VideoPlaybackBarProps) {
  const { t } = useTranslation()
  const paused = useVideoPaused(video)
  const duration = useVideoDuration(video)
  const currentTime = useVideoCurrentTime(video)
  const muted = useVideoMuted(video)
  const playbackRate = useVideoPlaybackRate(video)
  const [scrubbing, setScrubbing] = useState(false)
  // Time under the pointer, for the scrub preview. Null = pointer is away.
  const [previewSec, setPreviewSec] = useState<number | null>(null)
  // While scrubbing the thumb follows the dragged value directly, not the
  // video's (laggy under a fast drag) currentTime — otherwise the controlled
  // input rubber-bands against the decoder.
  const [scrubValue, setScrubValue] = useState(0)
  const scrubBeforeStateRef = useRef<{ wasPlaying: boolean } | null>(null)
  const scrubTargetRef = useRef(0)
  const seekRafRef = useRef(0)
  // A coalesced seek still queued when the bar unmounts would otherwise fire
  // against a video that may already belong to another clip.
  useEffect(
    () => () => {
      if (seekRafRef.current) cancelAnimationFrame(seekRafRef.current)
    },
    []
  )

  const onPlayPause = () => {
    if (!video) return
    if (video.paused || video.ended) {
      void video.play().catch(ignorePlaybackError)
    } else {
      video.pause()
    }
  }
  const seekBy = (deltaSec: number) => {
    if (!video) return
    const next = clamp(video.currentTime + deltaSec, 0, video.duration || 0)
    setVideoCurrentTime(video, next)
  }
  const stepFrame = (direction: 1 | -1) => {
    if (!video) return
    if (!video.paused) video.pause()
    setVideoCurrentTime(
      video,
      adjacentFrameTime(
        frameIndex,
        video.currentTime,
        direction,
        video.duration || 0
      )
    )
  }
  const onScrubInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!video) return
    const target = Number(e.target.value)
    if (!scrubbing) {
      setScrubbing(true)
      scrubBeforeStateRef.current = { wasPlaying: !video.paused }
      if (!video.paused) video.pause()
    }
    scrubTargetRef.current = target
    setScrubValue(target)
    // Coalesce to at most one seek per animation frame: a fast drag fires many
    // `input` events, and queueing a `currentTime` write for each stacks up
    // seeks the decoder can't service in time (WKWebView), so the picture lags
    // the thumb. During the drag prefer `fastSeek` (snaps to the nearest
    // keyframe — cheap); `endScrub` lands the exact frame.
    if (seekRafRef.current) return
    seekRafRef.current = requestAnimationFrame(() => {
      seekRafRef.current = 0
      if (typeof video.fastSeek === 'function') {
        video.fastSeek(scrubTargetRef.current)
      } else {
        setVideoCurrentTime(video, scrubTargetRef.current)
      }
    })
  }
  const onScrubPointerMove = (e: React.PointerEvent<HTMLInputElement>) => {
    if (!Number.isFinite(duration) || duration <= 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = clamp((e.clientX - rect.left) / rect.width, 0, 1)
    setPreviewSec(ratio * duration)
  }
  const endScrub = () => {
    if (!scrubbing) return
    setScrubbing(false)
    if (seekRafRef.current) {
      cancelAnimationFrame(seekRafRef.current)
      seekRafRef.current = 0
    }
    // Precise final landing — `fastSeek` above only snapped to keyframes.
    if (video) setVideoCurrentTime(video, scrubTargetRef.current)
    const before = scrubBeforeStateRef.current
    scrubBeforeStateRef.current = null
    if (before?.wasPlaying && video) {
      void video.play().catch(ignorePlaybackError)
    }
  }
  const onMuteToggle = () => {
    if (!video) return
    setVideoMuted(video, !video.muted)
  }
  const onSpeedSelect = (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (!video) return
    setVideoPlaybackRate(video, Number(e.target.value))
  }
  const isDisabled = !video || !Number.isFinite(duration) || duration <= 0
  const scrubPercent =
    !isDisabled && duration > 0
      ? clamp((currentTime / duration) * 100, 0, 100)
      : 0

  // Decode a coarse strip of stills once per source so a drag has something
  // to show at every position immediately. `currentSrc` is the resolved
  // playback URL, so on a 4K clip this reads the 1080p proxy rather than
  // competing with the player for the original.
  const previewSrc = video?.currentSrc || null
  useEffect(() => {
    if (!previewSrc || !Number.isFinite(duration) || duration <= 0) return
    prefetchThumbnails(previewSrc, thumbnailStripTimesMs(duration * 1000))
    return cancelThumbnailPrefetch
  }, [previewSrc, duration])

  // Nearest strip frame, never an exact decode: seeking per pointer move would
  // always land after the thumb has moved on.
  const hoverSec = scrubbing ? scrubValue : previewSec
  const previewUrl =
    previewSrc != null && hoverSec != null
      ? nearestCachedThumbnail(previewSrc, hoverSec * 1000)
      : null
  const previewPercent =
    hoverSec != null && duration > 0
      ? clamp((hoverSec / duration) * 100, 0, 100)
      : 0

  return (
    <div className="border-t border-white/10 bg-black px-2 py-0.5 text-media-overlay-foreground">
      <div className="flex h-6 items-center gap-0.5">
        <BarButton
          icon={SkipBack}
          title={t('video.skipBack')}
          onClick={() => seekBy(-SEEK_JUMP_SEC)}
          disabled={isDisabled}
        />
        <BarButton
          icon={StepBack}
          title={t('video.stepBack')}
          onClick={() => stepFrame(-1)}
          disabled={isDisabled}
        />
        <BarButton
          icon={paused ? Play : Pause}
          title={paused ? t('video.play') : t('video.pause')}
          onClick={onPlayPause}
          disabled={!video}
        />
        <BarButton
          icon={StepForward}
          title={t('video.stepForward')}
          onClick={() => stepFrame(1)}
          disabled={isDisabled}
        />
        <BarButton
          icon={SkipForward}
          title={t('video.skipForward')}
          onClick={() => seekBy(SEEK_JUMP_SEC)}
          disabled={isDisabled}
        />

        {/* Time runs left to right in every language: the scrubber, its
            hover preview (placed by `left`) and the pointer maths
            (`clientX - rect.left`) are all physical, so the track is kept
            out of RTL mirroring rather than half-mirrored. */}
        <div
          dir="ltr"
          className="relative mx-1 flex min-w-24 flex-1 items-center"
        >
          {previewUrl && hoverSec != null && (
            <div
              // Anchored to the track itself, so the card follows the thumb
              // exactly at any panel width without magic offsets.
              className="pointer-events-none absolute bottom-full z-20 mb-2 -translate-x-1/2 rounded border border-white/20 bg-black/90 p-0.5 shadow-lg"
              style={{ left: `${previewPercent}%` }}
            >
              <img src={previewUrl} alt="" className="w-40 rounded-sm" />
              <span className="mt-0.5 block text-center font-mono text-[10px] tabular-nums">
                {formatShortTime(hoverSec)}
              </span>
            </div>
          )}
          <input
            type="range"
            min={0}
            max={Number.isFinite(duration) && duration > 0 ? duration : 1}
            step={0.01}
            value={
              scrubbing ? scrubValue : Math.min(currentTime, duration || 0)
            }
            onChange={onScrubInput}
            onPointerUp={endScrub}
            // Arrow / Page / Home / End keys step the range one input at a
            // time. Without this, a keyboard scrub stayed "in progress" until
            // the field lost focus, showing only the nearest keyframe.
            onKeyUp={endScrub}
            onBlur={endScrub}
            onPointerMove={onScrubPointerMove}
            onPointerLeave={() => setPreviewSec(null)}
            disabled={isDisabled}
            aria-label={t('video.scrubber')}
            style={{
              background: `linear-gradient(to right, rgb(244 244 245) 0%, rgb(244 244 245) ${scrubPercent}%, rgb(113 113 122) ${scrubPercent}%, rgb(113 113 122) 100%)`,
            }}
            className="h-1 w-full cursor-pointer appearance-none rounded-full disabled:cursor-not-allowed disabled:opacity-50 [&::-moz-range-thumb]:h-2 [&::-moz-range-thumb]:w-2 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-media-overlay-foreground [&::-moz-range-track]:bg-transparent [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-transparent [&::-webkit-slider-thumb]:mt-[-2px] [&::-webkit-slider-thumb]:h-2 [&::-webkit-slider-thumb]:w-2 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-media-overlay-foreground"
          />
        </div>

        <BarButton
          icon={muted ? VolumeX : Volume2}
          title={muted ? t('video.unmute') : t('video.mute')}
          onClick={onMuteToggle}
          disabled={!video}
        />

        <span
          className="min-w-[70px] text-end font-mono text-[11px] font-semibold tabular-nums text-media-overlay-foreground"
          aria-label={t('video.currentTime')}
        >
          {formatShortTime(currentTime)} / {formatShortTime(duration || 0)}
        </span>

        <select
          value={playbackRate}
          onChange={onSpeedSelect}
          disabled={!video}
          aria-label={t('video.playbackSpeed')}
          className="h-5 w-14 cursor-pointer rounded border border-white/15 bg-white/10 px-1 font-mono text-[10px] font-semibold tabular-nums text-media-overlay-foreground hover:bg-white/15 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {SPEED_OPTIONS.map(s => (
            <option key={s} value={s}>
              {s}×
            </option>
          ))}
        </select>
      </div>
    </div>
  )
}

interface BarButtonProps {
  icon: typeof Play
  title: string
  onClick: () => void
  disabled?: boolean
  size?: 'sm' | 'lg'
}

function BarButton({
  icon: Icon,
  title,
  onClick,
  disabled,
  size = 'sm',
}: BarButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={cn(
        'inline-flex items-center justify-center rounded transition-colors',
        size === 'lg' ? 'h-6 w-6' : 'h-5 w-5',
        'text-media-overlay-foreground hover:bg-white/10',
        'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent'
      )}
    >
      <Icon className={cn(size === 'lg' ? 'h-3 w-3' : 'h-2.5 w-2.5')} />
    </button>
  )
}

// ─── video event → React hooks ────────────────────────────────────────────
// HTMLMediaElement values are mutable DOM state. `currentTime` can change
// between two synchronous reads while playing, so useSyncExternalStore must
// return a cached value and refresh that cache only from media events.

function useVideoSnapshot<T>(
  video: HTMLVideoElement | null,
  events: readonly string[],
  read: (v: HTMLVideoElement) => T,
  fallback: T
): T {
  const snapshotRef = useRef<T>(fallback)

  // Stable across renders through React Compiler, which also memoizes the
  // callers' `events` / `read` literals — no hand-written useCallback.
  const subscribe = (notify: () => void) => {
    if (!video) return () => undefined
    const update = () => {
      snapshotRef.current = read(video)
      notify()
    }
    snapshotRef.current = read(video)
    for (const ev of events) video.addEventListener(ev, update)
    return () => {
      for (const ev of events) video.removeEventListener(ev, update)
    }
  }

  const getSnapshot = () => (video ? snapshotRef.current : fallback)
  const getServerSnapshot = () => fallback
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

function useVideoPaused(video: HTMLVideoElement | null): boolean {
  return useVideoSnapshot(
    video,
    ['play', 'pause', 'playing', 'ended'],
    v => v.paused,
    true
  )
}
function useVideoDuration(video: HTMLVideoElement | null): number {
  return useVideoSnapshot(
    video,
    ['loadedmetadata', 'durationchange'],
    v => (Number.isFinite(v.duration) ? v.duration : 0),
    0
  )
}
function useVideoCurrentTime(video: HTMLVideoElement | null): number {
  return useVideoSnapshot(
    video,
    ['timeupdate', 'seeking', 'seeked', 'play', 'pause'],
    v => v.currentTime,
    0
  )
}
function useVideoMuted(video: HTMLVideoElement | null): boolean {
  return useVideoSnapshot(video, ['volumechange'], v => v.muted, false)
}
function useVideoPlaybackRate(video: HTMLVideoElement | null): number {
  return useVideoSnapshot(video, ['ratechange'], v => v.playbackRate, 1)
}

// ─── format helpers ───────────────────────────────────────────────────────

function pad2(n: number): string {
  return n.toString().padStart(2, '0')
}

function formatShortTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00'
  const totalSec = Math.floor(seconds)
  const s = totalSec % 60
  const m = Math.floor(totalSec / 60)
  return `${pad2(m)}:${pad2(s)}`
}

function clamp(v: number, lo: number, hi: number): number {
  if (Number.isNaN(v)) return lo
  return v < lo ? lo : v > hi ? hi : v
}

function setVideoCurrentTime(video: HTMLVideoElement, seconds: number) {
  video.currentTime = seconds
}

function setVideoMuted(video: HTMLVideoElement, muted: boolean) {
  video.muted = muted
}

function setVideoPlaybackRate(video: HTMLVideoElement, rate: number) {
  video.playbackRate = rate
}
