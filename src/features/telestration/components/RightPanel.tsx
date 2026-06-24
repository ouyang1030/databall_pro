import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeftRight,
  ArrowUpRight,
  ChevronRight,
  CircleDashed,
  CornerUpRight,
  Flashlight,
  Eraser,
  Loader2,
  Maximize2,
  Minimize2,
  MoveUpRight,
  Ruler,
  Spline,
  Sparkles,
  Square,
  Target,
  Wand2,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import { listen } from '@tauri-apps/api/event'
import { commands } from '@/lib/bindings'
import type { CalibrationKeyframe } from '@/lib/bindings'
import { useVfxVideo } from '@/features/vfx/context/VfxVideoContext'
import { maybeAutoStartAiTracking } from '@/features/telestration/hooks/useAutoTrackingPipeline'
import { cn } from '@/lib/utils'
import { useVfxStore } from '@/features/vfx/store/vfxStore'
import { useVfxToolStore } from '@/features/vfx/store/vfxToolStore'
import { TOOLS } from '@/features/vfx/tools'
import type { ArrowStyle, VfxEffect, VfxToolKind } from '@/features/vfx/types'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { PitchSchematic } from '@/features/tracking-ai/components/PitchSchematic'
import {
  lookupReference,
  shortReferenceLabel,
} from '@/features/tracking-ai/utils/fieldReferences'

/**
 * Telestration right panel — Metrica Play3 / Hudl Sportscode-inspired.
 *
 * Layout:
 *   ┌──────────────────────────────┐
 *   │ Arrows / Common / …          │  ← stacked preset sections
 *   │ ┌─────┬─────┬─────┐          │
 *   │ │Halo │Spot │Boxes│  …       │
 *   │ └─────┴─────┴─────┘          │
 *   ├──────────────────────────────┤
 *   │ ▸ AI Tracking                │  ← collapsible section
 *   │ ▸ Masking                    │
 *   └──────────────────────────────┘
 *
 * Replaces the flat icon row of the old VfxToolbar in the clip-edit header.
 */
export function RightPanel() {
  // Widen the panel when the calibration section is expanded so the inline
  // pitch picker + schematic have room to be clickable.
  const expanded = useCalibrationStore(s => s.expanded)
  return (
    <aside
      className={cn(
        'flex h-full shrink-0 flex-col border-l border-zinc-800 bg-zinc-950/95 text-zinc-200 transition-[width]',
        expanded ? 'w-[26rem]' : 'w-60'
      )}
      aria-label="VFX panel"
    >
      <div className="flex flex-1 flex-col overflow-y-auto">
        <PresetLibrary />
        <Disclosure
          title="calibration"
          icon={Target}
          defaultOpen
          renderStatus={() => <CalibrationStatusPill />}
        >
          <CalibrationBody />
        </Disclosure>
        <Disclosure
          title="aiTracking"
          icon={Sparkles}
          defaultOpen
          renderStatus={() => <AiTrackingStatusPill />}
        >
          <AiTrackingBody />
        </Disclosure>
        <Disclosure title="masking" icon={Square}>
          <ComingSoonBody />
        </Disclosure>
      </div>
    </aside>
  )
}

// ─── Categorized preset library ───────────────────────────────────────────

type PresetKind = 'overlay' | 'tool'
type PresetCategory = 'arrows' | 'common' | 'analysis' | 'shapes'

interface Preset {
  id: string
  category: PresetCategory
  kind: PresetKind
  icon: LucideIcon
  i18nKey: string
  /** For 'overlay' presets — selector + toggler. */
  selector?: (s: ReturnType<typeof useVfxToolStore.getState>) => boolean
  toggle?: () => void
  /** For 'tool' presets — VfxToolKind. */
  tool?: VfxToolKind
  /** When the tool is 'arrow', the variant the preset selects. The next
   *  arrow drawn will use this style. */
  arrowStyle?: ArrowStyle
}

// Categories mirror LiveTagPro's tool palette vocabulary so analysts moving
// between tools don't have to relearn naming. Order = display order in tabs.
const CATEGORIES: readonly PresetCategory[] = [
  'arrows',
  'common',
  'analysis',
  'shapes',
]

/**
 * Tool presets are derived from `TOOLS` so that adding a new effect
 * kind to `vfx/tools/` automatically shows up in this panel — one
 * source of truth instead of a parallel hand-maintained list.
 *
 * Arrow gets four variant presets instead of one because the arrow
 * drawer takes a style parameter that's chosen at tile-click time
 * rather than baked into the tool descriptor.  Overlay presets
 * (halo / spotlight / boxes / ballTrail / auto distance) stay
 * hardcoded because they're store toggles on `useVfxToolStore`, not
 * effect-tools registered in TOOLS.
 */
const ARROW_VARIANT_PRESETS: readonly Preset[] = [
  {
    id: 'arrow-straight',
    category: 'arrows',
    kind: 'tool',
    icon: ArrowUpRight,
    i18nKey: 'telestration.vfx.arrowStraight',
    tool: 'arrow',
    arrowStyle: 'straight',
  },
  {
    id: 'arrow-dashed',
    category: 'arrows',
    kind: 'tool',
    icon: MoveUpRight,
    i18nKey: 'telestration.vfx.arrowDashed',
    tool: 'arrow',
    arrowStyle: 'dashed',
  },
  {
    id: 'arrow-double',
    category: 'arrows',
    kind: 'tool',
    icon: ArrowLeftRight,
    i18nKey: 'telestration.vfx.arrowDouble',
    tool: 'arrow',
    arrowStyle: 'double',
  },
  {
    id: 'arrow-curved',
    category: 'arrows',
    kind: 'tool',
    icon: CornerUpRight,
    i18nKey: 'telestration.vfx.arrowCurved',
    tool: 'arrow',
    arrowStyle: 'curved',
  },
]

const OVERLAY_PRESETS: readonly Preset[] = [
  {
    id: 'halo',
    category: 'common',
    kind: 'overlay',
    icon: CircleDashed,
    i18nKey: 'telestration.vfx.halo',
    selector: s => s.showHalo,
    toggle: () => useVfxToolStore.getState().toggleHalo(),
  },
  {
    id: 'spotlight',
    category: 'common',
    kind: 'overlay',
    icon: Flashlight,
    i18nKey: 'telestration.vfx.spotlight',
    selector: s => s.showSpotlight,
    toggle: () => useVfxToolStore.getState().toggleSpotlight(),
  },
  {
    id: 'boxes',
    category: 'common',
    kind: 'overlay',
    icon: Square,
    i18nKey: 'telestration.vfx.boxes',
    selector: s => s.showBoxes,
    toggle: () => useVfxToolStore.getState().toggleBoxes(),
  },
  {
    id: 'ballTrail',
    category: 'common',
    kind: 'overlay',
    icon: Spline,
    i18nKey: 'telestration.vfx.ballTrail',
    selector: s => s.showBallTrail,
    toggle: () => useVfxToolStore.getState().toggleBallTrail(),
  },
  {
    id: 'distance',
    category: 'analysis',
    kind: 'overlay',
    icon: Ruler,
    i18nKey: 'telestration.vfx.distanceLine',
    selector: s => s.showDistanceLine,
    toggle: () => useVfxToolStore.getState().toggleDistanceLine(),
  },
]

/**
 * `arrow` is excluded — it has four variant presets above with their
 * own arrowStyle metadata, and exposing a plain `arrow` tile alongside
 * them would be redundant.
 */
const SINGLE_TOOL_KINDS_EXCLUDED: ReadonlySet<VfxEffect['kind']> = new Set([
  'arrow',
])

const SINGLE_TOOL_PRESETS: readonly Preset[] = Object.values(TOOLS)
  .filter(
    (tool): tool is (typeof TOOLS)[keyof typeof TOOLS] =>
      !SINGLE_TOOL_KINDS_EXCLUDED.has(tool.kind)
  )
  .map<Preset>(tool => ({
    id: tool.kind,
    category: tool.category,
    kind: 'tool',
    icon: tool.icon,
    i18nKey: tool.i18nKey,
    tool: tool.toolMode,
  }))

const PRESETS: readonly Preset[] = [
  ...ARROW_VARIANT_PRESETS,
  ...SINGLE_TOOL_PRESETS,
  ...OVERLAY_PRESETS,
]

function PresetLibrary() {
  const { t } = useTranslation()
  return (
    <div className="border-b border-zinc-800 px-1.5 pt-1.5 pb-2">
      {CATEGORIES.map(cat => {
        const items = PRESETS.filter(p => p.category === cat)
        if (items.length === 0) return null
        return (
          <section key={cat} className="mb-2.5 last:mb-0">
            <h3 className="mb-1 px-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
              {t(`telestration.panel.cat.${cat}`)}
            </h3>
            <PresetGrid items={items} />
          </section>
        )
      })}
    </div>
  )
}

function PresetGrid({ items }: { items: readonly Preset[] }) {
  return (
    <ul className="grid grid-cols-4 gap-1.5">
      {items.map(preset => (
        <li key={preset.id}>
          <PresetTile preset={preset} />
        </li>
      ))}
    </ul>
  )
}

function PresetTile({ preset }: { preset: Preset }) {
  const { t } = useTranslation()
  const Icon = preset.icon

  const isOverlayActive = useVfxToolStore(state =>
    preset.kind === 'overlay' && preset.selector
      ? preset.selector(state)
      : false
  )
  const selectedTool = useVfxStore(s => s.selectedTool)
  const currentArrowStyle = useVfxStore(s => s.defaults.arrow.style)
  // For arrow-variant tiles, "active" means both the tool is `arrow` AND the
  // store's defaultArrowStyle matches this tile — otherwise multiple arrow
  // tiles would all light up simultaneously.
  const isToolActive =
    preset.kind === 'tool' &&
    preset.tool !== undefined &&
    selectedTool === preset.tool &&
    (preset.arrowStyle === undefined || currentArrowStyle === preset.arrowStyle)
  const active = isOverlayActive || isToolActive

  const onClick = () => {
    if (preset.kind === 'overlay' && preset.toggle) {
      preset.toggle()
      return
    }
    if (preset.kind === 'tool' && preset.tool) {
      const tool = preset.tool
      // Arrow-style tiles always set the style; toggling off only when both
      // tool AND style already match the current selection.
      if (preset.arrowStyle) {
        useVfxStore.getState().setDefaultArrowStyle(preset.arrowStyle)
        const shouldDeactivate =
          selectedTool === tool && currentArrowStyle === preset.arrowStyle
        useVfxStore.getState().setTool(shouldDeactivate ? 'none' : tool)
        return
      }
      useVfxStore.getState().setTool(selectedTool === tool ? 'none' : tool)
    }
  }

  const label = t(preset.i18nKey)

  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      title={label}
      className={cn(
        'group flex aspect-square w-full flex-col items-center justify-center gap-0.5 rounded-md border text-[9px] transition-colors',
        active
          ? 'border-sky-500/60 bg-sky-500/10 text-sky-200 shadow-[0_0_0_1px_rgba(56,189,248,0.18)_inset]'
          : 'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100'
      )}
    >
      <Icon
        className={cn(
          'h-4 w-4 transition-colors',
          active ? 'text-sky-300' : 'text-zinc-400 group-hover:text-zinc-200'
        )}
      />
      <span className="max-w-full truncate px-0.5 text-center leading-tight">
        {label}
      </span>
    </button>
  )
}

// ─── Disclosure (collapsible section) ─────────────────────────────────────

interface DisclosureProps {
  /** Key under `telestration.panel.section.*` for the section title. */
  title: string
  icon: LucideIcon
  defaultOpen?: boolean
  /** Optional small inline status node rendered on the right of the header. */
  renderStatus?: () => ReactNode
  children: ReactNode
}

function Disclosure({
  title,
  icon: Icon,
  defaultOpen = false,
  renderStatus,
  children,
}: DisclosureProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="border-b border-zinc-800 last:border-b-0">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-zinc-300 transition-colors hover:bg-zinc-900/60"
      >
        <ChevronRight
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-zinc-500 transition-transform',
            open && 'rotate-90 text-zinc-300'
          )}
        />
        <Icon className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
        <span className="flex-1 truncate">
          {t(`telestration.panel.section.${title}`)}
        </span>
        {renderStatus && <span className="shrink-0">{renderStatus()}</span>}
      </button>
      {open && (
        <div className="border-t border-zinc-800/60 px-3 py-2.5">
          {children}
        </div>
      )}
    </section>
  )
}

// ─── AI Tracking section ──────────────────────────────────────────────────

function AiTrackingStatusPill() {
  const isRunning = useTrackingStore(s => s.aiTracking.isRunning)
  const progress = useTrackingStore(s => s.aiTracking.progress)
  const totalFrames = useTrackingStore(s => s.aiTracking.totalFrames)
  const error = useTrackingStore(s => s.aiTracking.error)

  if (error) {
    return (
      <span className="inline-flex items-center rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-medium text-red-300">
        ✕
      </span>
    )
  }
  if (isRunning) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
        {Math.round(progress)}%
      </span>
    )
  }
  if (totalFrames > 0) {
    // Completed at least once this session — confirm with a static badge.
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
        ✓
      </span>
    )
  }
  // Idle — never ran this session. Show a muted "—" so the user knows the
  // pill component itself is wired (just no job yet), not missing.
  return (
    <span className="inline-flex items-center rounded-full bg-zinc-800 px-2 py-0.5 text-[10px] font-medium text-zinc-500">
      —
    </span>
  )
}

function AiTrackingBody() {
  const { t } = useTranslation()
  const isRunning = useTrackingStore(s => s.aiTracking.isRunning)
  const progress = useTrackingStore(s => s.aiTracking.progress)
  const currentFrame = useTrackingStore(s => s.aiTracking.currentFrame)
  const totalFrames = useTrackingStore(s => s.aiTracking.totalFrames)
  const backend = useTrackingStore(s => s.aiTracking.backend)
  const error = useTrackingStore(s => s.aiTracking.error)

  if (error) {
    return (
      <p className="text-xs leading-relaxed text-red-300">
        <span className="font-medium">{t('telestration.panel.ai.failed')}</span>
        <br />
        <span className="text-red-200/80">{error}</span>
      </p>
    )
  }

  if (!isRunning && totalFrames === 0) {
    return (
      <p className="text-xs leading-relaxed text-zinc-500">
        {t('telestration.panel.ai.idle')}
      </p>
    )
  }

  const pct = Math.round(progress)
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="text-zinc-400">
          {isRunning
            ? t('telestration.panel.ai.running')
            : t('telestration.panel.ai.done')}
        </span>
        <span className="font-mono tabular-nums text-zinc-200">{pct}%</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-800">
        <div
          className={cn(
            'h-full transition-all',
            isRunning ? 'bg-sky-500' : 'bg-emerald-500'
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="flex items-center justify-between font-mono text-[10px] tabular-nums text-zinc-500">
        <span>
          {currentFrame.toLocaleString()} / {totalFrames.toLocaleString()}{' '}
          {t('telestration.panel.ai.frames')}
        </span>
        {backend ? <BackendChip provider={backend} /> : null}
      </div>
    </div>
  )
}

/**
 * Compact execution-provider label. Green for hardware-accelerated paths
 * (CoreML / CUDA / DirectML), amber for CPU fallback. Reads from
 * trackingStore.aiTracking.backend, which is set by the `ai-tracking-backend`
 * event the Rust consumer emits after the sidecar's BackendBenchmark.
 */
function BackendChip({ provider }: { provider: string }) {
  const accelerated =
    provider.includes('CoreML') ||
    provider.includes('CUDA') ||
    provider.includes('Dml')
  const label = provider.replace('ExecutionProvider', '')
  return (
    <span
      title={provider}
      className={cn(
        'inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide',
        accelerated
          ? 'bg-emerald-500/15 text-emerald-300'
          : 'bg-amber-500/15 text-amber-300'
      )}
    >
      {label}
    </span>
  )
}

function ComingSoonBody() {
  const { t } = useTranslation()
  return (
    <p className="text-xs leading-relaxed text-zinc-500">
      {t('telestration.panel.comingSoon')}
    </p>
  )
}

// ─── Calibration section ──────────────────────────────────────────────────

function CalibrationStatusPill() {
  const status = useCalibrationStore(s => s.status)
  const confidence = useCalibrationStore(s => s.confidence)

  if (status === 'failed') {
    return (
      <span className="inline-flex items-center rounded-full bg-red-500/15 px-2 py-0.5 text-[10px] font-medium text-red-300">
        ✕
      </span>
    )
  }
  if (status === 'auto-running') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/15 px-2 py-0.5 text-[10px] font-medium text-sky-300">
        <Loader2 className="h-2.5 w-2.5 animate-spin" />
      </span>
    )
  }
  if (status === 'awaiting-manual') {
    return (
      <span className="inline-flex items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
        !
      </span>
    )
  }
  if (status === 'auto') {
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
        {confidence > 0 ? `${Math.round(confidence * 100)}%` : '✓'}
      </span>
    )
  }
  if (status === 'manual') {
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
        {confidence > 0 ? `${Math.round(confidence * 100)}%` : '✓'}
      </span>
    )
  }
  // idle
  return (
    <span className="inline-flex items-center rounded-full bg-zinc-800 px-2 py-0.5 text-[10px] font-medium text-zinc-500">
      —
    </span>
  )
}

function CalibrationBody() {
  const { t } = useTranslation()
  const status = useCalibrationStore(s => s.status)
  const confidence = useCalibrationStore(s => s.confidence)
  const method = useCalibrationStore(s => s.method)
  const error = useCalibrationStore(s => s.error)
  const videoId = useCalibrationStore(s => s.videoId)
  const requestManualOpen = useCalibrationStore(s => s.requestManualOpen)
  const showFieldLines = useVfxToolStore(s => s.showFieldLines)
  const toggleFieldLines = useVfxToolStore(s => s.toggleFieldLines)

  // Inline 2D pitch point-picker state (P2). Picking a dot arms it; the next
  // click on the paused video places its pixel correspondence. Picking an
  // already-placed dot removes it.
  const workingPoints = useCalibrationStore(s => s.workingPoints)
  const armedRefId = useCalibrationStore(s => s.armedRefId)
  const expanded = useCalibrationStore(s => s.expanded)
  const editing = useCalibrationStore(s => s.editing)
  const armRef = useCalibrationStore(s => s.armRef)
  const startManualMarking = useCalibrationStore(s => s.startManualMarking)
  const removeWorkingPoint = useCalibrationStore(s => s.removeWorkingPoint)
  const clearWorkingPoints = useCalibrationStore(s => s.clearWorkingPoints)
  const toggleExpanded = useCalibrationStore(s => s.toggleExpanded)
  const pointCount = Object.keys(workingPoints).length
  const placedIds = new Set(
    Object.keys(workingPoints).filter(id => lookupReference(id))
  )
  const handlePick = (refId: string) => {
    const wp = useCalibrationStore.getState().workingPoints
    const vals = Object.values(wp)
    // Picking a point from the schematic while the working set is still the
    // untouched auto-seeded overlay means "start manual marking from scratch":
    // drop the auto mapping and begin fresh. Once the user has hand-edited
    // anything (a manual point exists), picking just arms/removes normally so
    // they keep refining on top of the auto fit.
    const autoSeeded = vals.length > 0 && vals.every(p => !p.manual)
    if (autoSeeded) {
      startManualMarking(refId)
      return
    }
    if (refId in wp) removeWorkingPoint(refId)
    else armRef(refId)
  }

  // Size the Konva schematic to its container so the whole pitch is always
  // visible (no clipping by the panel edge) and it grows/shrinks with the
  // expand toggle. Konva needs an explicit pixel width, so we measure.
  const schematicRef = useRef<HTMLDivElement>(null)
  const [schematicWidth, setSchematicWidth] = useState(0)
  useEffect(() => {
    const el = schematicRef.current
    if (!el) return
    const ro = new ResizeObserver(entries => {
      const w = entries[0]?.contentRect.width
      if (w) setSchematicWidth(Math.floor(w))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const video = useVfxVideo()
  // Mirror the context video element into a ref so handlers can mutate
  // `.currentTime` (seeking): the React Compiler treats the context value as
  // immutable, but a ref's `.current` is an explicit escape hatch.
  const videoElRef = useRef<HTMLVideoElement | null>(null)
  useEffect(() => {
    videoElRef.current = video
  }, [video])

  // Calibration keyframes (moving-camera time anchors). Auto map adds one at the
  // current playhead; the list lets the user see/remove them. Refreshes on clip
  // change and whenever the calibration status flips (i.e. after a save).
  const [keyframes, setKeyframes] = useState<CalibrationKeyframe[]>([])
  const refreshKeyframes = useCallback(async () => {
    const project = useProjectStore.getState().currentProject
    const vid = useCalibrationStore.getState().videoId
    if (!project || !vid) {
      setKeyframes([])
      return
    }
    const res = await commands.listCalibrationKeyframes(project.id, vid)
    if (res.status === 'ok') setKeyframes(res.data)
  }, [])
  useEffect(() => {
    // Legitimate data-fetch effect: the keyframe list comes from the backend
    // on clip change / after a save (status flip) — it isn't derivable during
    // render, and setKeyframes runs after the async load resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshKeyframes()
  }, [videoId, status, refreshKeyframes])
  const handleDeleteKeyframe = async (timeMs: number) => {
    const project = useProjectStore.getState().currentProject
    if (!project || !videoId) return
    await commands.deleteCalibrationKeyframe(project.id, videoId, timeMs)
    void refreshKeyframes()
  }
  const fmtKeyframeTime = (ms: number) => {
    const totalSec = ms / 1000
    const m = Math.floor(totalSec / 60)
    return `${m}:${(totalSec - m * 60).toFixed(2).padStart(5, '0')}`
  }
  // Stable handler (not an inline arrow mutating `video` inside JSX) so the
  // React Compiler doesn't flag the playhead mutation as a render-time write.
  const seekToKeyframe = useCallback((timeMs: number) => {
    const v = videoElRef.current
    if (v) v.currentTime = timeMs / 1000
  }, [])

  // ── Per-frame field tracking (dense calibration pass) ────────────────
  // Unlike "Auto-map whole clip" (sparse keyframes + interpolation, which lags
  // a fast pan), this calibrates EVERY frame so the overlay tracks the camera
  // exactly. Progress/done/error arrive as `field-tracking-*` Tauri events.
  const [trackProgress, setTrackProgress] = useState<{
    current: number
    total: number
    written: number
  } | null>(null)
  const trackJobIdRef = useRef<string | null>(null)
  const trackUnlistenRef = useRef<(() => void)[]>([])
  const bumpTrackEpoch = useCalibrationStore(s => s.bumpTrackEpoch)
  const cleanupTrackListeners = useCallback(() => {
    trackUnlistenRef.current.forEach(fn => fn())
    trackUnlistenRef.current = []
  }, [])
  // Detach listeners if the panel unmounts mid-pass.
  useEffect(() => cleanupTrackListeners, [cleanupTrackListeners])

  // Isolate clips: switching the selected clip abandons the PREVIOUS clip's
  // in-flight field-tracking UI. The RightPanel is mounted once (no per-clip
  // remount), so without this the old job's progress bar + completion handler
  // bled onto the newly-selected clip's Calibration panel. The Rust job keeps
  // running and still writes its own clip's track; we just stop reflecting it
  // here. (Runs on clip switch only — videoId changes via beginClip.)
  useEffect(() => {
    cleanupTrackListeners()
    trackJobIdRef.current = null
    // Imperative reset on clip switch (detach listeners + clear the progress
    // bar) — not derivable during render, so the synchronous setState here is
    // intentional.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTrackProgress(null)
  }, [videoId, cleanupTrackListeners])

  const handleFieldTracking = async () => {
    const project = useProjectStore.getState().currentProject
    if (!project || !videoId) return
    const videoPath = `${project.projectDir}/clips/${videoId}`
    const store = useCalibrationStore.getState()
    cleanupTrackListeners()
    setTrackProgress({ current: 0, total: 0, written: 0 })
    store.setStatus('auto-running')
    try {
      const unProg = await listen<{
        jobId: string
        currentFrame: number
        totalFrames: number
        written: number
      }>('field-tracking-progress', e => {
        if (e.payload.jobId !== trackJobIdRef.current) return
        setTrackProgress({
          current: e.payload.currentFrame,
          total: e.payload.totalFrames,
          written: e.payload.written,
        })
      })
      const unDone = await listen<{
        jobId: string
        written: number
        meanConfidence: number
        lowConfCount: number
      }>('field-tracking-complete', e => {
        if (e.payload.jobId !== trackJobIdRef.current) return
        cleanupTrackListeners()
        trackJobIdRef.current = null
        setTrackProgress(null)
        bumpTrackEpoch()
        void refreshKeyframes()
        const { written, meanConfidence, lowConfCount } = e.payload
        void (async () => {
          const tMs = Math.max(0, Math.round((video?.currentTime ?? 0) * 1000))
          // Overall confidence counts hand-corrected frames as 100%, so it
          // matches what the user sees being refined. Fall back to the raw mean.
          const overallRes = await commands.calibrationOverallConfidence(
            project.id,
            videoId
          )
          const overall =
            overallRes.status === 'ok'
              ? (overallRes.data ?? meanConfidence)
              : meanConfidence
          const res = await commands.calibrationAtTime(project.id, videoId, tMs)
          if (res.status === 'ok' && res.data) {
            store.setResolved(res.data, 'auto', 'per-frame', overall)
            if (overall >= 0.9) {
              // Good enough → auto-start AI tracking (the dense ROI now tracks
              // the moving camera). Decoupled from clip entry by design.
              const videoPath = `${project.projectDir}/clips/${videoId}`
              await maybeAutoStartAiTracking({
                projectId: project.id,
                videoId,
                videoPath,
                confidence: overall,
              })
            } else if (
              overall < 0.6 ||
              (written > 0 && lowConfCount / written > 0.2)
            ) {
              // Weak pass → nudge the user to refine before it auto-tracks.
              store.setAwaitingManual('per-frame', overall)
            }
          } else {
            store.setStatus('idle')
          }
        })()
      })
      const unErr = await listen<{ jobId: string; message: string }>(
        'field-tracking-error',
        e => {
          if (e.payload.jobId !== trackJobIdRef.current) return
          cleanupTrackListeners()
          trackJobIdRef.current = null
          setTrackProgress(null)
          store.setError(e.payload.message)
        }
      )
      trackUnlistenRef.current = [unProg, unDone, unErr]
      const res = await commands.startFieldTracking(
        project.id,
        videoId,
        videoPath,
        1
      )
      if (res.status === 'ok') {
        trackJobIdRef.current = res.data
      } else {
        cleanupTrackListeners()
        setTrackProgress(null)
        store.setError(
          typeof res.error === 'string' ? res.error : JSON.stringify(res.error)
        )
      }
    } catch (err) {
      cleanupTrackListeners()
      setTrackProgress(null)
      store.setError(err instanceof Error ? err.message : String(err))
    }
  }

  const handleCancelFieldTracking = async () => {
    const jid = trackJobIdRef.current
    if (jid) await commands.cancelFieldTracking(jid)
    // The runner still emits `field-tracking-complete` after the cancel break,
    // which clears progress + applies the partial track via the listener above.
  }

  // ── presentation ────────────────────────────────────────────────────
  const isBusy = trackProgress !== null || status === 'auto-running'
  const showAlreadyTracked =
    (status === 'auto' || status === 'manual') && method === 'cached'

  return (
    <div className="space-y-2">
      <div className="space-y-1 text-xs">
        {status === 'idle' && (
          <p className="text-zinc-500">
            {t('telestration.panel.calibration.idle')}
          </p>
        )}
        {showAlreadyTracked && (
          <p className="text-zinc-400">
            {t('telestration.panel.calibration.cached')}
          </p>
        )}
        {status === 'auto' && !showAlreadyTracked && (
          <p className="text-zinc-400">
            {t('telestration.panel.calibration.autoDone', {
              confidence: Math.round(confidence * 100),
              method: method || 'cv',
            })}
          </p>
        )}
        {status === 'manual' && (
          <p className="text-zinc-400">
            {t('telestration.panel.calibration.manualDone')}
          </p>
        )}
        {status === 'awaiting-manual' && (
          <p className="text-amber-300/90">
            {t('telestration.panel.calibration.awaitingManual', {
              confidence: Math.round(confidence * 100),
            })}
          </p>
        )}
        {status === 'failed' && error && (
          <p className="leading-snug text-red-300">
            <span className="font-medium">
              {t('telestration.panel.calibration.failed')}
            </span>
            <br />
            <span className="text-red-200/80">{error}</span>
          </p>
        )}
        {status === 'auto-running' && (
          <p className="text-sky-300">
            {t('telestration.panel.calibration.running')}
          </p>
        )}
      </div>

      <label className="flex cursor-pointer items-center justify-between rounded-md bg-zinc-900/60 px-2 py-1.5 text-[11px] text-zinc-300 hover:bg-zinc-900">
        <span>{t('telestration.panel.calibration.showOverlay')}</span>
        <input
          type="checkbox"
          checked={showFieldLines}
          onChange={toggleFieldLines}
          className="h-3 w-3 accent-amber-500"
        />
      </label>

      {/* "Auto map" is the per-frame field-tracking pass over the whole clip
          (calibrate every frame → the overlay tracks a moving camera with no
          interpolation lag). It replaces the old single-frame auto-map (which
          cold-started from a stale seed and often returned 0%) and the separate
          whole-clip button. While running it becomes a Cancel. */}
      <div className="flex gap-1.5">
        {trackProgress !== null ? (
          <button
            type="button"
            onClick={() => void handleCancelFieldTracking()}
            className="inline-flex flex-1 items-center justify-center gap-1 rounded-md bg-zinc-800 px-2 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:bg-zinc-700"
            title={t('telestration.panel.calibration.autoMapCancelHint') ?? ''}
          >
            <Loader2 className="h-3 w-3 animate-spin" />
            {trackProgress.total > 0
              ? t('telestration.panel.calibration.autoMapProgressPct', {
                  pct: Math.min(
                    99,
                    Math.round(
                      (trackProgress.current / trackProgress.total) * 100
                    )
                  ),
                })
              : t('telestration.panel.calibration.autoMapProgress', {
                  done: trackProgress.current,
                })}
            <X className="h-3 w-3" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleFieldTracking()}
            disabled={isBusy || !videoId}
            className={cn(
              'inline-flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium transition',
              isBusy
                ? 'bg-zinc-800 text-zinc-500'
                : 'bg-amber-500/90 text-zinc-950 hover:bg-amber-400'
            )}
            title={t('telestration.panel.calibration.autoMapHint') ?? ''}
          >
            <Wand2 className="h-3 w-3" />
            {t('telestration.panel.calibration.autoMap')}
          </button>
        )}
        <button
          type="button"
          onClick={requestManualOpen}
          disabled={!videoId}
          className={cn(
            'inline-flex flex-1 items-center justify-center gap-1 rounded-md px-2 py-1.5 text-[11px] font-medium transition',
            !videoId
              ? 'bg-zinc-800 text-zinc-500'
              : 'bg-zinc-800 text-zinc-200 hover:bg-zinc-700'
          )}
        >
          {t('telestration.panel.calibration.manualMap')}
        </button>
      </div>

      {/* ── Inline 2D pitch point picker ─────────────────────────────── */}
      <div className="mt-1 space-y-1.5 rounded-md border border-zinc-800 bg-zinc-900/40 p-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-medium uppercase tracking-wide text-zinc-400">
            {t('telestration.panel.calibration.picker')}
          </span>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[10px] tabular-nums text-zinc-500">
              {pointCount}
            </span>
            <button
              type="button"
              onClick={() => clearWorkingPoints()}
              disabled={pointCount === 0}
              title={t('telestration.panel.calibration.clearPoints')}
              aria-label={t('telestration.panel.calibration.clearPoints')}
              className="text-zinc-500 transition hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-zinc-500"
            >
              <Eraser className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={toggleExpanded}
              title={t(
                expanded
                  ? 'telestration.panel.calibration.collapse'
                  : 'telestration.panel.calibration.expand'
              )}
              aria-label={t(
                expanded
                  ? 'telestration.panel.calibration.collapse'
                  : 'telestration.panel.calibration.expand'
              )}
              className="text-zinc-500 transition hover:text-zinc-200"
            >
              {expanded ? (
                <Minimize2 className="h-3.5 w-3.5" />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
        <div ref={schematicRef} className="overflow-hidden rounded">
          {schematicWidth > 0 && (
            <PitchSchematic
              width={schematicWidth}
              placedIds={placedIds}
              armedRefId={armedRefId}
              onPick={handlePick}
            />
          )}
        </div>
        <p className="text-[10px] leading-tight text-zinc-500">
          {editing
            ? armedRefId
              ? t('telestration.panel.calibration.pickerArmedHint', {
                  point: shortReferenceLabel(armedRefId),
                })
              : t('telestration.panel.calibration.pickerHint')
            : t('telestration.panel.calibration.pickerPausedHint')}
        </p>
      </div>

      {keyframes.length > 0 && (
        <div className="mt-2 space-y-1">
          <div className="text-[10px] font-medium uppercase tracking-wide text-zinc-500">
            {t('telestration.panel.calibration.keyframes') ??
              'Camera keyframes'}{' '}
            ({keyframes.length})
          </div>
          {keyframes.map(kf => {
            // LiveTag-style status: low-confidence auto frames get flagged for
            // review (amber), good auto frames are "automatic" (green), manual
            // keyframes (no confidence) are neutral.
            const conf = kf.confidence
            const isAuto = conf != null
            const lowConf = isAuto && conf < 0.55
            const label = lowConf
              ? t('telestration.panel.calibration.kfReview')
              : isAuto
                ? t('telestration.panel.calibration.kfAutomatic')
                : t('telestration.panel.calibration.kfManual')
            return (
              <div
                key={kf.id}
                role="button"
                tabIndex={0}
                onClick={() => seekToKeyframe(kf.timeMs)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    seekToKeyframe(kf.timeMs)
                  }
                }}
                title={
                  t('telestration.panel.calibration.seekKeyframe') ??
                  'Jump to this frame'
                }
                className={cn(
                  'cursor-pointer rounded border-l-2 px-2 py-1 text-[11px] transition hover:bg-zinc-800',
                  lowConf
                    ? 'border-amber-500/70 bg-amber-500/5'
                    : isAuto
                      ? 'border-emerald-500/60 bg-zinc-900'
                      : 'border-zinc-600 bg-zinc-900'
                )}
              >
                <div className="flex items-center justify-between">
                  <span className="tabular-nums text-zinc-300">
                    {fmtKeyframeTime(kf.timeMs)}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {isAuto && (
                      <span
                        className={cn(
                          'font-mono text-[9px] tabular-nums',
                          lowConf ? 'text-amber-300' : 'text-emerald-300'
                        )}
                      >
                        {Math.round(conf * 100)}%
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation()
                        void handleDeleteKeyframe(kf.timeMs)
                      }}
                      className="text-zinc-500 transition hover:text-red-400"
                      title={
                        t('telestration.panel.calibration.deleteKeyframe') ??
                        'Delete keyframe'
                      }
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                </div>
                <div
                  className={cn(
                    'text-[9px] leading-tight',
                    lowConf
                      ? 'text-amber-400/90'
                      : isAuto
                        ? 'text-emerald-400/80'
                        : 'text-zinc-500'
                  )}
                >
                  {label}
                </div>
              </div>
            )
          })}
          <p className="text-[10px] leading-tight text-zinc-600">
            {t('telestration.panel.calibration.keyframesHint') ??
              'Auto map adds a keyframe at the current time; the overlay interpolates between them.'}
          </p>
        </div>
      )}
    </div>
  )
}
