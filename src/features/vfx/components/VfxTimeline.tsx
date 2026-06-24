import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { useTranslation } from 'react-i18next'
import { Eye, KeySquare, Sparkles, ZoomIn, ZoomOut } from 'lucide-react'

import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { useVfxStore } from '../store/vfxStore'
import type { VfxEffect } from '../types'

interface VfxTimelineProps {
  /** Live reference to the video DOM node; the timeline subscribes to it
   *  directly so the playhead can update at 60 fps without re-rendering
   *  the React tree. */
  video: HTMLVideoElement | null
  effects: readonly VfxEffect[]
  selectedEffectId: string | null
}

const noop = () => undefined
const MIN_ZOOM_PX_PER_SEC = 5
const MAX_ZOOM_PX_PER_SEC = 200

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
  return Boolean(
    target.closest('input, textarea, select, [contenteditable="true"]')
  )
}

function seekVideo(video: HTMLVideoElement, timeSec: number): void {
  // Direct currentTime assignment is more precise for timeline/ruler clicks
  // than fastSeek, which may snap to keyframes depending on the browser.
  Object.assign(video, { currentTime: timeSec })
}

/**
 * Mini timeline strip — LiveTagPro-inspired layout.
 *
 *   ┌─ [ Objects | AI Tracking | Keying | Appearance ]  Zoom 100% ─┐
 *   │ 00:00     00:05     00:10     00:15     00:20                │
 *   │ ▬▬▬▬▬                                                         │
 *   │ ▭▭▭▭▭▭▭▭                                                      │
 *   │       │← playhead                                             │
 *   └───────────────────────────────────────────────────────────────┘
 *
 * Only the "Objects" tab shows real content for now; the rest are visible
 * placeholders so analysts coming from LiveTagPro / Premiere see the
 * familiar shape even before we wire those modes up.
 */
export function VfxTimeline({
  video,
  effects,
  selectedEffectId,
}: VfxTimelineProps) {
  const { t } = useTranslation()
  const playheadRef = useRef<HTMLDivElement | null>(null)
  const durationMs = useVideoDurationMs(video)
  const [zoomPxPerSec, setZoomPxPerSec] = useState(20)

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!video || isEditableTarget(event.target)) return
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return

      event.preventDefault()
      const duration = Number.isFinite(video.duration) ? video.duration : 0
      const direction = event.key === 'ArrowRight' ? 1 : -1
      seekVideo(
        video,
        Math.min(duration, Math.max(0, video.currentTime + direction / 30))
      )
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [video])

  useEffect(() => {
    if (!video) return
    let rafId = 0
    const tick = () => {
      const node = playheadRef.current
      const duration = Number.isFinite(video.duration) ? video.duration : 0
      if (node && duration > 0) {
        const time = Math.max(0, Math.min(duration, video.currentTime))
        node.style.left = `${time * zoomPxPerSec}px`
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [video, zoomPxPerSec])

  const tickMarks = useMemo(() => {
    if (!durationMs || durationMs <= 0)
      return [] as { ms: number; label: string }[]
    const durSec = durationMs / 1000
    const intervalSec = pickTickIntervalSec(zoomPxPerSec)
    const marks: { ms: number; label: string }[] = []
    for (let s = 0; s <= durSec; s += intervalSec) {
      marks.push({ ms: s * 1000, label: formatTimecode(s) })
    }
    return marks
  }, [durationMs, zoomPxPerSec])

  return (
    <div className="flex h-full min-h-0 flex-col bg-zinc-950 text-zinc-300">
      <Tabs
        defaultValue="objects"
        className="flex min-h-0 flex-1 flex-col gap-0"
      >
        <div className="flex h-8 items-center gap-2 border-b border-zinc-800 bg-zinc-900 px-2">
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
              comingSoon
            />
            <TimelineTab
              value="keying"
              icon={KeySquare}
              label={t('telestration.timeline.tabs.keying')}
              comingSoon
            />
            <TimelineTab
              value="appearance"
              icon={Eye}
              label={t('telestration.timeline.tabs.appearance')}
              comingSoon
            />
          </TabsList>
          <div className="ml-auto flex items-center gap-0 font-mono text-xs tabular-nums text-zinc-500">
            <button
              type="button"
              onClick={() =>
                setZoomPxPerSec(z => Math.max(MIN_ZOOM_PX_PER_SEC, z - 5))
              }
              disabled={zoomPxPerSec <= MIN_ZOOM_PX_PER_SEC}
              title={t('telestration.timeline.zoom')}
              className="inline-flex h-6 w-5 items-center justify-center rounded text-zinc-300 hover:bg-zinc-800 hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <span className="w-11 text-center text-[10px] text-zinc-500">
              {zoomPxPerSec}px/s
            </span>
            <button
              type="button"
              onClick={() =>
                setZoomPxPerSec(z => Math.min(MAX_ZOOM_PX_PER_SEC, z + 5))
              }
              disabled={zoomPxPerSec >= MAX_ZOOM_PX_PER_SEC}
              title={t('telestration.timeline.zoom')}
              className="inline-flex h-6 w-5 items-center justify-center rounded text-zinc-300 hover:bg-zinc-800 hover:text-zinc-50 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent"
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
            selectedEffectId={selectedEffectId}
            playheadRef={playheadRef}
            tickMarks={tickMarks}
            emptyLabel={t('telestration.timeline.empty')}
          />
        </TabsContent>
        <TabsContent value="aiTracking" className="px-3 py-3">
          <ComingSoonStrip label={t('telestration.timeline.tabs.comingSoon')} />
        </TabsContent>
        <TabsContent value="keying" className="px-3 py-3">
          <ComingSoonStrip label={t('telestration.timeline.tabs.comingSoon')} />
        </TabsContent>
        <TabsContent value="appearance" className="px-3 py-3">
          <ComingSoonStrip label={t('telestration.timeline.tabs.comingSoon')} />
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
  comingSoon?: boolean
}

function TimelineTab({
  value,
  label,
  count,
  icon: Icon,
  comingSoon,
}: TimelineTabProps) {
  return (
    <TabsTrigger
      value={value}
      className={cn(
        'h-7 px-2 text-[11px] font-medium uppercase tracking-wide',
        comingSoon ? 'text-zinc-600' : 'text-zinc-400'
      )}
    >
      {Icon && <Icon className="h-3 w-3" />}
      <span>{label}</span>
      {typeof count === 'number' && (
        <span className="ml-1 rounded bg-zinc-800 px-1 text-[10px] tabular-nums text-zinc-300">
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
  selectedEffectId: string | null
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
  selectedEffectId,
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
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const durationSec = durationMs ? durationMs / 1000 : 0
  const contentWidth = Math.max(durationSec * zoomPxPerSec, 100)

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
      const anchorTime = (el.scrollLeft + anchorX) / zoomPxPerSec
      const factor = event.deltaY > 0 ? 0.9 : 1.1

      setZoomPxPerSec(prev => {
        const next = Math.round(
          Math.min(
            MAX_ZOOM_PX_PER_SEC,
            Math.max(MIN_ZOOM_PX_PER_SEC, prev * factor)
          )
        )
        requestAnimationFrame(() => {
          el.scrollLeft = Math.max(0, anchorTime * next - anchorX)
        })
        return next
      })
    }

    el.addEventListener('wheel', handleWheel, { passive: false })
    return () => el.removeEventListener('wheel', handleWheel)
  }, [durationMs, zoomPxPerSec, setZoomPxPerSec])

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
        style={{ width: `${contentWidth}px` }}
      >
        {/* Time ruler */}
        {durationMs && durationMs > 0 ? (
          <div
            data-timeline-ruler
            className="relative h-6 cursor-pointer select-none border-b border-zinc-800 bg-zinc-900 transition-colors hover:bg-zinc-800/50"
          >
            {tickMarks.map(mark => (
              <div
                key={mark.ms}
                className="pointer-events-none absolute top-0 bottom-0 border-l border-zinc-700 pl-1 text-[10px] tabular-nums text-zinc-500"
                style={{ left: `${(mark.ms / 1000) * zoomPxPerSec}px` }}
              >
                <span className="mt-0.5 block">{mark.label}</span>
                <span className="absolute bottom-0 left-1 h-2 w-px bg-zinc-600" />
              </div>
            ))}
          </div>
        ) : null}

        {effects.length === 0 ? (
          <p className="py-4 text-center text-[11px] text-zinc-600">
            {emptyLabel}
          </p>
        ) : (
          <ul className="space-y-1">
            {effects.map(effect => {
              const start = effect.startMs ?? 0
              const end = effect.endMs ?? durationMs ?? 0
              const leftPct =
                durationMs && durationMs > 0 ? (start / durationMs) * 100 : 0
              const widthPct =
                durationMs && durationMs > 0
                  ? Math.max(0.5, ((end - start) / durationMs) * 100)
                  : 100
              const isSelected = effect.id === selectedEffectId
              return (
                <li key={effect.id} className="relative h-3">
                  <button
                    type="button"
                    onClick={() =>
                      useVfxStore
                        .getState()
                        .selectEffect(isSelected ? null : effect.id)
                    }
                    aria-pressed={isSelected}
                    title={`${effect.kind}${isSelected ? ' (selected)' : ''}`}
                    className={cn(
                      'absolute top-0 h-3 rounded-sm transition',
                      isSelected
                        ? 'ring-1 ring-zinc-100 ring-offset-1 ring-offset-zinc-950'
                        : 'opacity-80 hover:opacity-100'
                    )}
                    style={{
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                      backgroundColor: segmentColor(effect),
                    }}
                  />
                  {effect.kind === 'arrow' &&
                    effect.keyframes &&
                    effect.keyframes.length > 0 &&
                    durationMs &&
                    durationMs > 0 &&
                    effect.keyframes.map(kf => (
                      <div
                        key={kf.tMs}
                        aria-hidden
                        className="pointer-events-none absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rotate-45 border border-zinc-900 bg-zinc-100"
                        style={{ left: `${(kf.tMs / durationMs) * 100}%` }}
                      />
                    ))}
                </li>
              )
            })}
          </ul>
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
  )
}

function ComingSoonStrip({ label }: { label: string }) {
  return (
    <div className="flex h-12 items-center justify-center rounded border border-dashed border-zinc-800 text-[11px] uppercase tracking-wide text-zinc-600">
      {label}
    </div>
  )
}

/** Extract a presentational colour from an effect for its timeline segment. */
function segmentColor(effect: VfxEffect): string {
  if (effect.kind === 'zone') return effect.stroke
  if (effect.kind === 'magnifier') return effect.border
  if (effect.kind === 'distanceLine') return effect.color ?? '#22c55e'
  return effect.color
}
