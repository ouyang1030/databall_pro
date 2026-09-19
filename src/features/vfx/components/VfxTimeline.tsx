import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { Sparkles, ZoomIn, ZoomOut } from 'lucide-react'

import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import type { FrameIndex } from '@/lib/bindings'
import { useVfxStore } from '@/shared/stores/vfxStore'
import { useVfxToolStore } from '@/shared/stores/vfxToolStore'
import { cachedThumbnail, captureThumbnail } from '../lib/frameThumbnail'
import { adjacentFrameTime } from '../lib/frameNav'
import type { FieldPosition } from '../lib/fieldPosition'
import {
  buildDrawingDotGroups,
  scrollDrawingDotIntoView,
  type DrawingDot,
} from '../lib/timelineDrawingDots'
import type { Detection, DetectionFrame, VfxEffect } from '../types'

interface VfxTimelineProps {
  /** Live reference to the video DOM node; the timeline subscribes to it
   *  directly so the playhead can update at 60 fps without re-rendering
   *  the React tree. */
  video: HTMLVideoElement | null
  effects: readonly VfxEffect[]
  /** Exact frame timing shared with the playback bar. */
  frameIndex?: FrameIndex | null
  /** AI detection lookup for the current playhead — feeds the AI Tracking
   *  tab's per-player readout. Same source the video overlay draws from. */
  getFrameAt?: (timeSec: number) => DetectionFrame | null
  /** Per-player FIFA-field (105×68 m) positions at the given time, keyed by
   *  trackId. Undefined when the clip isn't calibrated. */
  getFieldPositions?: (timeSec: number) => Map<number, FieldPosition> | null
}

const noop = () => undefined
const MIN_ZOOM_PX_PER_SEC = 5
const MAX_ZOOM_PX_PER_SEC = 200
const DRAWING_DOT_MATCH_EPSILON_MS = 5
/** Keeps the centred frame-zero dot/playhead inside the scroll surface. */
export const TIMELINE_LEADING_GUTTER_PX = 6

function useVideoDurationMs(video: HTMLVideoElement | null): number | null {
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

/**
 * Tick interval (seconds) chosen by zoom only — mirrors the simple
 * ladder used by TimelinePanel's TimelineRuler so both timelines feel
 * identical at the same zoom level.  The ruler itself is sized
 * exactly to `duration × zoom` (see the JSX below), so a short clip
 * just renders a short ruler instead of stretching one stale tick
 * across the panel.
 */
function pickTickIntervalSec(zoomPxPerSec: number): number {
  if (zoomPxPerSec > 50) return 1
  if (zoomPxPerSec > 10) return 5
  return 10
}

function formatTimecode(totalSec: number): string {
  const m = Math.floor(totalSec / 60)
  const s = Math.floor(totalSec % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

/**
 * Decide whether a wheel event should zoom (vs. let the native
 * overflow-x scroller pan).  Heuristic, tuned for macOS where the OS
 * smooths mouse-wheel deltas into fractional pixel values that look
 * identical to a trackpad scroll:
 *
 *   - Pinch / Cmd+wheel  → zoom  (ctrlKey or metaKey set)
 *   - Trackpad two-finger swipe → pan  (has a horizontal component;
 *     real mice with a vertical wheel never produce deltaX)
 *   - Everything else (vertical-only wheel) → zoom
 */
function isZoomWheel(event: WheelEvent): boolean {
  if (event.ctrlKey || event.metaKey) return true
  if (event.deltaX !== 0) return false
  return true
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  // Widgets that use the arrow keys themselves — including this panel's own
  // tabs — keep them; stepping the video from there also paused it.
  return Boolean(
    target.closest(
      'input, textarea, select, [contenteditable="true"], [role="tab"], ' +
        '[role="menuitem"], [role="slider"], [role="radio"], [role="option"]'
    )
  )
}

function seekVideo(video: HTMLVideoElement, timeSec: number): void {
  // Direct currentTime assignment is more precise for timeline/ruler clicks
  // than fastSeek, which may snap to keyframes depending on the browser.
  Object.assign(video, { currentTime: timeSec })
}

function DrawingMarkerJumpIcon({ direction }: { direction: 'prev' | 'next' }) {
  const tipX = direction === 'prev' ? 4.5 : 11.5
  const tailX = direction === 'prev' ? 12.5 : 3.5
  const upperX = direction === 'prev' ? 7.5 : 8.5
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className="h-4 w-4" fill="none">
      <path
        d={`M${tailX} 8H${tipX}M${upperX} 4.75L${tipX} 8l${upperX - tipX} 3.25`}
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={tipX} cy="8" r="1.35" fill="currentColor" />
    </svg>
  )
}

/**
 * Mini timeline strip — LiveTagPro-inspired layout.
 *
 *   ┌─ [ Objects | AI Tracking ]                    Zoom 100% ─┐
 *   │ 00:00     00:05     00:10     00:15     00:20                │
 *   │ ▬▬▬▬▬                                                         │
 *   │ ▭▭▭▭▭▭▭▭                                                      │
 *   │       │← playhead                                             │
 *   └───────────────────────────────────────────────────────────────┘
 *
 * Objects and AI Tracking are the only implemented timeline modes. Unbuilt
 * placeholder modes stay out of the production interface.
 */
export function VfxTimeline({
  video,
  effects,
  frameIndex = null,
  getFrameAt,
  getFieldPositions,
}: VfxTimelineProps) {
  const { t } = useTranslation()
  const playheadRef = useRef<HTMLDivElement | null>(null)
  const objectsScrollerRef = useRef<HTMLDivElement | null>(null)
  const durationMs = useVideoDurationMs(video)
  const currentTimeSec = useVideoTimeSec(video)
  const holds = useVfxStore(state => state.holds)
  const [zoomPxPerSec, setZoomPxPerSec] = useState(20)
  const dotGroups = buildDrawingDotGroups(effects, holds)
  const currentMs = currentTimeSec * 1000
  const previousDot = [...dotGroups]
    .reverse()
    .find(group => group.ms < currentMs - DRAWING_DOT_MATCH_EPSILON_MS)
  const nextDot = dotGroups.find(
    group => group.ms > currentMs + DRAWING_DOT_MATCH_EPSILON_MS
  )

  const jumpToDot = (target: DrawingDot | undefined) => {
    if (!video || !target) return
    video.pause()
    seekVideo(video, (target.ms + 2) / 1000)
    requestAnimationFrame(() => {
      const scroller = objectsScrollerRef.current
      if (!scroller) return
      scrollDrawingDotIntoView(
        scroller,
        TIMELINE_LEADING_GUTTER_PX + (target.ms / 1000) * zoomPxPerSec
      )
    })
  }

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!video || isEditableTarget(event.target)) return
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return

      event.preventDefault()
      const duration = Number.isFinite(video.duration) ? video.duration : 0
      const direction = event.key === 'ArrowRight' ? 1 : -1
      video.pause()
      seekVideo(
        video,
        adjacentFrameTime(frameIndex, video.currentTime, direction, duration)
      )
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [video, frameIndex])

  // The playhead follows the video every frame while it plays, and is placed
  // once on each pause, seek or load. It used to run at 60 Hz regardless,
  // redrawing an unchanged position for as long as the video sat paused —
  // which is most of the time in an annotation tool.
  useEffect(() => {
    if (!video) return
    let rafId = 0
    const place = () => {
      const node = playheadRef.current
      const duration = Number.isFinite(video.duration) ? video.duration : 0
      if (node && duration > 0) {
        const time = Math.max(0, Math.min(duration, video.currentTime))
        node.style.left = `${time * zoomPxPerSec}px`
      }
    }
    const tick = () => {
      place()
      rafId = video.paused ? 0 : requestAnimationFrame(tick)
    }
    const start = () => {
      if (rafId === 0) rafId = requestAnimationFrame(tick)
    }
    const placeOnce = () => {
      place()
      if (!video.paused) start()
    }
    const events = ['play', 'playing'] as const
    const settles = [
      'pause',
      'seeked',
      'loadedmetadata',
      'durationchange',
    ] as const
    for (const name of events) video.addEventListener(name, start)
    for (const name of settles) video.addEventListener(name, placeOnce)
    placeOnce()
    return () => {
      cancelAnimationFrame(rafId)
      for (const name of events) video.removeEventListener(name, start)
      for (const name of settles) video.removeEventListener(name, placeOnce)
    }
  }, [video, zoomPxPerSec])

  const tickMarks: { ms: number; label: string }[] = []
  if (durationMs && durationMs > 0) {
    const durSec = durationMs / 1000
    const intervalSec = pickTickIntervalSec(zoomPxPerSec)
    for (let s = 0; s <= durSec; s += intervalSec) {
      tickMarks.push({ ms: s * 1000, label: formatTimecode(s) })
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-workspace text-foreground">
      <Tabs
        defaultValue="objects"
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <div className="flex h-8 items-center gap-2 border-b border-border bg-panel px-2">
          <TabsList variant="line" className="h-7 gap-3 bg-transparent p-0">
            <TimelineTab
              value="objects"
              label={t('telestration.timeline.tabs.objects')}
              count={effects.length}
            />
            <TimelineTab
              value="aiTracking"
              icon={Sparkles}
              label={t('telestration.timeline.tabs.aiTracking')}
            />
          </TabsList>
          <div className="ms-auto flex items-center gap-0 font-mono text-xs tabular-nums text-foreground-subtle">
            <button
              type="button"
              onClick={() => jumpToDot(previousDot)}
              disabled={!previousDot}
              title={t('telestration.timeline.previousDrawing')}
              aria-label={t('telestration.timeline.previousDrawing')}
              className="inline-flex h-7 w-7 items-center justify-center rounded text-foreground hover:bg-panel-hover hover:text-foreground active:bg-panel-active disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <DrawingMarkerJumpIcon direction="prev" />
            </button>
            <button
              type="button"
              onClick={() => jumpToDot(nextDot)}
              disabled={!nextDot}
              title={t('telestration.timeline.nextDrawing')}
              aria-label={t('telestration.timeline.nextDrawing')}
              className="me-1 inline-flex h-7 w-7 items-center justify-center rounded text-foreground hover:bg-panel-hover hover:text-foreground active:bg-panel-active disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <DrawingMarkerJumpIcon direction="next" />
            </button>
            <button
              type="button"
              onClick={() =>
                setZoomPxPerSec(z => Math.max(MIN_ZOOM_PX_PER_SEC, z - 5))
              }
              disabled={zoomPxPerSec <= MIN_ZOOM_PX_PER_SEC}
              title={t('telestration.timeline.zoom')}
              className="inline-flex h-6 w-5 items-center justify-center rounded text-foreground hover:bg-panel-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="w-11 text-center text-[10px] text-foreground-subtle">
              {t('telestration.timeline.zoomLevel', { value: zoomPxPerSec })}
            </span>
            <button
              type="button"
              onClick={() =>
                setZoomPxPerSec(z => Math.min(MAX_ZOOM_PX_PER_SEC, z + 5))
              }
              disabled={zoomPxPerSec >= MAX_ZOOM_PX_PER_SEC}
              title={t('telestration.timeline.zoom')}
              className="inline-flex h-6 w-5 items-center justify-center rounded text-foreground hover:bg-panel-hover hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <TabsContent
          value="objects"
          className="min-h-0 flex-1 overflow-auto px-3 py-2"
        >
          <ObjectsTabBody
            durationMs={durationMs}
            zoomPxPerSec={zoomPxPerSec}
            setZoomPxPerSec={setZoomPxPerSec}
            video={video}
            effects={effects}
            dotGroups={dotGroups}
            scrollerRef={objectsScrollerRef}
            playheadRef={playheadRef}
            tickMarks={tickMarks}
            emptyLabel={t('telestration.timeline.empty')}
          />
        </TabsContent>
        <TabsContent
          value="aiTracking"
          className="flex min-h-0 flex-1 flex-col px-3 py-3"
        >
          <AiTrackingTabBody
            video={video}
            getFrameAt={getFrameAt}
            getFieldPositions={getFieldPositions}
          />
        </TabsContent>
      </Tabs>
    </div>
  )
}

interface TimelineTabProps {
  value: string
  label: string
  count?: number
  icon?: typeof Sparkles
}

function TimelineTab({ value, label, count, icon: Icon }: TimelineTabProps) {
  return (
    <TabsTrigger
      value={value}
      className="h-7 px-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground"
    >
      {Icon && <Icon className="h-3 w-3" />}
      <span>{label}</span>
      {typeof count === 'number' && (
        <span className="ms-1 rounded bg-panel-raised px-1 text-[10px] tabular-nums text-foreground">
          {count}
        </span>
      )}
    </TabsTrigger>
  )
}

interface ObjectsTabBodyProps {
  durationMs: number | null
  zoomPxPerSec: number
  setZoomPxPerSec: (update: (prev: number) => number) => void
  video: HTMLVideoElement | null
  effects: readonly VfxEffect[]
  dotGroups: DrawingDot[]
  scrollerRef: React.RefObject<HTMLDivElement | null>
  playheadRef: React.RefObject<HTMLDivElement | null>
  tickMarks: { ms: number; label: string }[]
  emptyLabel: string
}

function ObjectsTabBody({
  durationMs,
  zoomPxPerSec,
  setZoomPxPerSec,
  video,
  effects,
  dotGroups,
  scrollerRef,
  playheadRef,
  tickMarks,
  emptyLabel,
}: ObjectsTabBodyProps) {
  const [isPanning, setIsPanning] = useState(false)
  const panRef = useRef<{
    pointerId: number
    startX: number
    startScrollLeft: number
    moved: boolean
    startedOnRuler: boolean
  } | null>(null)
  const durationSec = durationMs ? durationMs / 1000 : 0
  const contentWidth = Math.max(durationSec * zoomPxPerSec, 100)

  const seekToMs = (ms: number) => {
    if (!video) return
    video.pause()
    // +2 ms nudge matches HoldBlock/timeOfFrame so the keyframe seek lands on
    // the exact frame the drawing was authored on.
    seekVideo(video, (ms + 2) / 1000)
  }

  const seekAtClientX = (clientX: number, ruler: HTMLElement) => {
    if (!video || !durationMs || durationMs <= 0) return
    const rect = ruler.getBoundingClientRect()
    const x = clientX - rect.left
    seekVideo(video, Math.min(durationSec, Math.max(0, x / zoomPxPerSec)))
  }

  // ── Wheel routing — match main-window TimelinePanel ──────────────
  // Zoom triggers (anchored on cursor): pinch (ctrlKey from trackpad,
  // metaKey from Cmd+wheel) or a real mouse wheel.  Trackpad two-finger
  // swipe (small fractional pixel deltas) falls through to native
  // overflow-x:auto scrolling.  Native non-passive listener so
  // preventDefault() actually blocks the page-zoom default on Ctrl+wheel.
  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return

    const handleWheel = (event: WheelEvent) => {
      if (!durationMs || durationMs <= 0) return
      if (!isZoomWheel(event)) return
      event.preventDefault()

      if (panRef.current) return

      const rect = el.getBoundingClientRect()
      const anchorX = event.clientX - rect.left
      const anchorTime =
        Math.max(0, el.scrollLeft + anchorX - TIMELINE_LEADING_GUTTER_PX) /
        zoomPxPerSec
      const factor = event.deltaY > 0 ? 0.9 : 1.1

      setZoomPxPerSec(prev => {
        const next = Math.round(
          Math.min(
            MAX_ZOOM_PX_PER_SEC,
            Math.max(MIN_ZOOM_PX_PER_SEC, prev * factor)
          )
        )
        requestAnimationFrame(() => {
          el.scrollLeft = Math.max(
            0,
            TIMELINE_LEADING_GUTTER_PX + anchorTime * next - anchorX
          )
        })
        return next
      })
    }

    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => el.removeEventListener('wheel', handleWheel)
  }, [durationMs, zoomPxPerSec, setZoomPxPerSec, scrollerRef])

  // ── Pointer drag → pan only ──────────────────────────────────────
  const startPan = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    if ((event.target as HTMLElement).closest('button, input, select')) return

    panRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startScrollLeft: event.currentTarget.scrollLeft,
      moved: false,
      startedOnRuler: Boolean(
        (event.target as HTMLElement).closest('[data-timeline-ruler]')
      ),
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setIsPanning(true)
  }

  const movePan = (event: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (!pan || pan.pointerId !== event.pointerId) return

    const dx = event.clientX - pan.startX
    if (Math.abs(dx) > 2) {
      pan.moved = true
    }
    event.currentTarget.scrollLeft = pan.startScrollLeft - dx
  }

  const endPan = (event: React.PointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (!pan || pan.pointerId !== event.pointerId) return
    panRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    setIsPanning(false)
    if (!pan.moved && pan.startedOnRuler) {
      // Pointer capture redirected the event target to the scroller, so
      // event.target.closest('[data-timeline-ruler]') no longer resolves
      // to the ruler.  Look it up via the captured currentTarget instead.
      const ruler = event.currentTarget.querySelector<HTMLElement>(
        '[data-timeline-ruler]'
      )
      if (ruler) seekAtClientX(event.clientX, ruler)
    }
  }

  // Zoom horizontally by sizing content as duration * pixels-per-second,
  // matching the main window timeline coordinate system.
  return (
    <div
      ref={scrollerRef}
      data-timeline-scroller
      // Time runs left to right in every language; the ruler, playhead and
      // pointer maths are physical, so the time surface is never mirrored.
      dir="ltr"
      className={cn(
        'h-full min-h-full overflow-x-auto overflow-y-hidden',
        isPanning ? 'cursor-grabbing' : 'cursor-grab'
      )}
      onPointerDown={startPan}
      onPointerMove={movePan}
      onPointerUp={endPan}
      onPointerCancel={endPan}
    >
      <div
        className="relative h-full min-h-full"
        style={{ width: `${contentWidth + TIMELINE_LEADING_GUTTER_PX}px` }}
      >
        <div
          data-timeline-time-surface
          className="absolute top-0 bottom-0"
          style={{
            left: `${TIMELINE_LEADING_GUTTER_PX}px`,
            width: `${contentWidth}px`,
          }}
        >
          {/* Time ruler */}
          {durationMs && durationMs > 0 ? (
            <div
              data-timeline-ruler
              className="relative h-6 cursor-pointer select-none border-b border-border bg-panel transition-colors hover:bg-panel-hover/50"
            >
              {tickMarks.map(mark => (
                <div
                  key={mark.ms}
                  className="pointer-events-none absolute top-0 bottom-0 border-l border-divider-strong pl-1 text-[10px] tabular-nums text-foreground-subtle"
                  style={{ left: `${(mark.ms / 1000) * zoomPxPerSec}px` }}
                >
                  <span className="mt-0.5 block">{mark.label}</span>
                  <span className="absolute bottom-0 left-1 h-2 w-px bg-panel-active" />
                </div>
              ))}
            </div>
          ) : null}

          {effects.length === 0 ? (
            <p className="py-4 text-center text-[11px] text-foreground-subtle">
              {emptyLabel}
            </p>
          ) : (
            <DrawingDotLane
              groups={dotGroups}
              zoomPxPerSec={zoomPxPerSec}
              videoSrc={video?.currentSrc || null}
              onSeek={seekToMs}
            />
          )}

          <div
            ref={playheadRef}
            className="pointer-events-none absolute top-6 bottom-0 z-50 w-px -translate-x-1/2 bg-cyan-400"
            style={{ left: '0%' }}
          >
            <div className="absolute top-0 left-1/2 h-0 w-0 -translate-x-1/2 border-t-8 border-r-[5px] border-l-[5px] border-t-cyan-400 border-r-transparent border-l-transparent" />
            <div className="h-full w-full bg-cyan-400 opacity-50" />
          </div>
        </div>
      </div>
    </div>
  )
}

/** Class → short label + colour for the readout. Team players get a team dot
 *  instead, so the class swatch here is only for non-team classes. */
const CLASS_META: Record<
  Detection['cls'],
  {
    labelKey:
      | 'telestration.timeline.aiTracking.cls.player'
      | 'telestration.timeline.aiTracking.cls.goalkeeper'
      | 'telestration.timeline.aiTracking.cls.referee'
      | 'telestration.timeline.aiTracking.cls.ball'
    dot: string
  }
> = {
  player: {
    labelKey: 'telestration.timeline.aiTracking.cls.player',
    dot: 'bg-foreground-subtle',
  },
  goalkeeper: {
    labelKey: 'telestration.timeline.aiTracking.cls.goalkeeper',
    dot: 'bg-amber-400',
  },
  referee: {
    labelKey: 'telestration.timeline.aiTracking.cls.referee',
    dot: 'bg-yellow-500',
  },
  ball: {
    labelKey: 'telestration.timeline.aiTracking.cls.ball',
    dot: 'bg-white',
  },
}

/** Track the video playhead, coarsely — `timeupdate` (~4 Hz) plus seek events
 *  is plenty for a data readout and avoids a per-frame rAF loop.
 *
 *  The snapshot is cached in a ref that is only written from the event
 *  handlers, so it stays constant between events. Reading `video.currentTime`
 *  directly in getSnapshot would advance on every render while playing, so the
 *  snapshot would never settle and React would throw "Maximum update depth
 *  exceeded". */
function useVideoTimeSec(video: HTMLVideoElement | null): number {
  const timeRef = useRef(video?.currentTime ?? 0)
  return useSyncExternalStore(
    callback => {
      if (!video) return noop
      const onChange = () => {
        timeRef.current = video.currentTime
        callback()
      }
      onChange()
      video.addEventListener('timeupdate', onChange)
      video.addEventListener('seeked', onChange)
      video.addEventListener('seeking', onChange)
      return () => {
        video.removeEventListener('timeupdate', onChange)
        video.removeEventListener('seeked', onChange)
        video.removeEventListener('seeking', onChange)
      }
    },
    () => timeRef.current,
    () => 0
  )
}

/**
 * AI Tracking tab — the tracker's live readout. Selecting this tab turns the
 * detection boxes on in the video panel (no manual toggle) and lists every
 * tracked object at the current playhead with its confidence and position.
 */
function AiTrackingTabBody({
  video,
  getFrameAt,
  getFieldPositions,
}: {
  video: HTMLVideoElement | null
  getFrameAt?: (timeSec: number) => DetectionFrame | null
  getFieldPositions?: (timeSec: number) => Map<number, FieldPosition> | null
}) {
  const { t } = useTranslation()

  // Selecting the tab shows boxes; leaving it hides them. Radix unmounts
  // inactive tab content, so mount/unmount maps to tab activation.
  useEffect(() => {
    useVfxToolStore.getState().setShowBoxes(true)
    return () => useVfxToolStore.getState().setShowBoxes(false)
  }, [])

  const timeSec = useVideoTimeSec(video)
  const frame = getFrameAt?.(timeSec) ?? null
  const detections = frame?.detections ?? []
  const fieldPositions = getFieldPositions?.(timeSec) ?? null

  // Stable ordering: team A, team B, then the rest; highest confidence first
  // within a group so the readout doesn't jitter as tracks flicker.
  const rows = [...detections].sort((a, b) => {
    const ta = a.team ?? 9
    const tb = b.team ?? 9
    if (ta !== tb) return ta - tb
    return b.conf - a.conf
  })

  const counts = detections.reduce(
    (acc, d) => {
      acc[d.cls] = (acc[d.cls] ?? 0) + 1
      return acc
    },
    {} as Record<string, number>
  )
  const avgConf =
    detections.length > 0
      ? detections.reduce((s, d) => s + d.conf, 0) / detections.length
      : 0

  if (detections.length === 0) {
    return (
      <div className="flex h-12 items-center justify-center rounded border border-dashed border-border text-[11px] uppercase tracking-wide text-foreground-subtle">
        {t('telestration.timeline.aiTracking.empty')}
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      {/* Summary */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className="text-foreground">
          {t('telestration.timeline.aiTracking.tracked', {
            count: detections.length,
          })}
        </span>
        {(['player', 'goalkeeper', 'referee', 'ball'] as const).map(cls =>
          counts[cls] ? (
            <span key={cls} className="inline-flex items-center gap-1">
              <span
                className={cn('h-2 w-2 rounded-full', CLASS_META[cls].dot)}
              />
              {t(CLASS_META[cls].labelKey)} {counts[cls]}
            </span>
          ) : null
        )}
        <span className="ms-auto tabular-nums">
          {t('telestration.timeline.aiTracking.avgConf')}{' '}
          {(avgConf * 100).toFixed(0)}%
        </span>
      </div>

      {/* Per-object readout — fills the remaining panel height and scrolls
          internally, so dragging the timeline taller reveals more rows. */}
      <div className="min-h-0 flex-1 overflow-y-auto rounded border border-border">
        <table className="w-full text-[11px] tabular-nums">
          <thead className="sticky top-0 bg-panel/95 text-[10px] uppercase tracking-wide text-foreground-subtle">
            <tr>
              <th className="px-2 py-1 text-start font-medium">
                {t('telestration.timeline.aiTracking.col.id')}
              </th>
              <th className="px-2 py-1 text-start font-medium">
                {t('telestration.timeline.aiTracking.col.type')}
              </th>
              <th className="px-2 py-1 text-end font-medium">
                {t('telestration.timeline.aiTracking.col.conf')}
              </th>
              <th className="px-2 py-1 text-end font-medium">
                {t('telestration.timeline.aiTracking.col.pitch')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((d, i) => (
              <PlayerRow
                key={d.trackId ?? `${d.cls}-${i}`}
                det={d}
                field={
                  d.trackId !== undefined
                    ? (fieldPositions?.get(d.trackId) ?? null)
                    : null
                }
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function PlayerRow({
  det,
  field,
}: {
  det: Detection
  field: FieldPosition | null
}) {
  const { t } = useTranslation()
  const conf = Math.round(det.conf * 100)
  return (
    <tr className="border-t border-border/70 text-foreground">
      <td className="px-2 py-1 font-mono">{det.trackId ?? '—'}</td>
      <td className="px-2 py-1">
        <span className="inline-flex items-center gap-1">
          <span
            className={cn('h-2 w-2 rounded-full', CLASS_META[det.cls].dot)}
          />
          {t(CLASS_META[det.cls].labelKey)}
        </span>
      </td>
      <td
        className={cn(
          'px-2 py-1 text-end',
          conf >= 70
            ? 'text-emerald-400'
            : conf >= 40
              ? 'text-amber-400'
              : 'text-rose-400'
        )}
      >
        {conf}%
      </td>
      <td className="px-2 py-1 text-end text-muted-foreground">
        {field ? `${field[0].toFixed(1)}, ${field[1].toFixed(1)}` : '—'}
      </td>
    </tr>
  )
}

/**
 * Blue-dot lane: one dot per source frame that carries drawings. Hovering a dot
 * reads out how many drawings sit there (static vs player-tracked / dynamic);
 * clicking seeks the video to that frame and pauses so the analyst can review
 * what was drawn. Shares the ruler/playhead px coordinate system.
 */
function DrawingDotLane({
  groups,
  zoomPxPerSec,
  videoSrc,
  onSeek,
}: {
  groups: DrawingDot[]
  zoomPxPerSec: number
  /** Source the preview thumbnails decode from — the player's current source
   *  (the proxy when one exists), so previews stay cheap on 4K clips. */
  videoSrc: string | null
  onSeek: (ms: number) => void
}) {
  const { t } = useTranslation()
  const [hoveredMs, setHoveredMs] = useState<number | null>(null)
  const thumbnail = useFrameThumbnail(videoSrc, hoveredMs)
  // Only name a category that's actually present: both → full breakdown; a
  // single kind → just that count (no "0 dynamic" noise).
  const tooltipFor = (g: DrawingDot): string => {
    if (g.static > 0 && g.dynamic > 0) {
      return t('telestration.timeline.drawingsTooltip', {
        static: g.static,
        dynamic: g.dynamic,
      })
    }
    return g.dynamic > 0
      ? t('telestration.timeline.drawingsDynamicOnly', { n: g.dynamic })
      : t('telestration.timeline.drawingsStaticOnly', { n: g.static })
  }
  return (
    <div className="relative h-6">
      {groups.map(g => (
        // Radix tooltip (not the native `title` attribute, which the macOS
        // Tauri webview renders unreliably or not at all) so hovering a dot
        // always shows its drawing breakdown.
        <Tooltip
          key={g.ms}
          onOpenChange={open =>
            // Guard against the closing dot clobbering the one just opened
            // when the pointer slides straight from one dot to the next.
            setHoveredMs(prev => (open ? g.ms : prev === g.ms ? null : prev))
          }
        >
          <TooltipTrigger asChild>
            <button
              type="button"
              data-drawing-dot-ms={g.ms}
              onClick={() => onSeek(g.ms)}
              aria-label={tooltipFor(g)}
              className="absolute top-1/2 flex h-3 w-3 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-sky-950 bg-sky-400 text-[8px] font-semibold text-sky-950 shadow transition hover:scale-110 hover:bg-sky-300"
              style={{ left: `${(g.ms / 1000) * zoomPxPerSec}px` }}
            >
              {g.total > 1 ? g.total : ''}
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" className="flex flex-col gap-1 p-1.5">
            {hoveredMs === g.ms && thumbnail ? (
              <img
                src={thumbnail}
                alt=""
                className="w-80 rounded-sm border border-divider-strong"
              />
            ) : null}
            <span>{tooltipFor(g)}</span>
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  )
}

/** Decoded still for the hovered dot's frame; null while decoding or on
 *  failure, in which case the tooltip stays text-only. */
function useFrameThumbnail(
  videoSrc: string | null,
  ms: number | null
): string | null {
  // Keyed by source+frame so a stale decode can never paint over the dot the
  // pointer has since moved to.
  const [decoded, setDecoded] = useState<{ key: string; url: string } | null>(
    null
  )
  useEffect(() => {
    if (!videoSrc || ms == null) return
    let cancelled = false
    void captureThumbnail(videoSrc, ms).then(url => {
      if (!cancelled && url) setDecoded({ key: `${videoSrc}@${ms}`, url })
    })
    return () => {
      cancelled = true
    }
  }, [videoSrc, ms])
  if (!videoSrc || ms == null) return null
  // A cached still renders on the first hover frame; a cold one waits for the
  // decode above to land.
  const cached = cachedThumbnail(videoSrc, ms)
  if (cached) return cached
  return decoded?.key === `${videoSrc}@${ms}` ? decoded.url : null
}
