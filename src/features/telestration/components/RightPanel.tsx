import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowUpRight,
  ChevronRight,
  CircleDashed,
  Flashlight,
  Eraser,
  Hourglass,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Play,
  Sparkles,
  Target,
  Timer,
  Wand2,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { toast } from 'sonner'

import { listen, type Event as TauriEvent } from '@tauri-apps/api/event'
import { commands } from '@/lib/bindings'
import type {
  CalibrationKeyframe,
  ReviewKind,
  ReviewReport,
} from '@/lib/bindings'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { ArrowLookControls } from '@/features/vfx/components/ArrowLookControls'
import { DistanceDisplayControl } from '@/features/vfx/components/DistanceDisplayControl'
import { ShineControls } from '@/features/vfx/components/ShineControls'
import { DribbleArrowIcon } from '@/features/vfx/components/DribbleArrowIcon'
import { LobArrowIcon } from '@/features/vfx/components/LobArrowIcon'
import {
  ARROW_WIDTH_PRESETS,
  nearestWidthKey,
} from '@/features/vfx/lib/arrowStyle'
import { DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS } from '@/features/vfx/lib/spotlightTrail'
import { useVfxVideo } from '@/features/vfx/context/VfxVideoContext'
import {
  AUTO_TRACK_CONFIDENCE,
  evaluateTrackingGate,
  maybeAutoStartAiTracking,
  startTrackingManually,
  type TrackingGate,
} from '@/features/telestration/hooks/useAutoTrackingPipeline'
import { cn } from '@/lib/utils'
import { useVfxStore } from '@/shared/stores/vfxStore'
import { useVfxToolStore } from '@/shared/stores/vfxToolStore'
import { TOOLS } from '@/features/vfx/tools'
import type {
  TrackedPlayerRingStyle,
  VfxEffect,
  VfxToolKind,
  ZoneFillStyle,
} from '@/features/vfx/types'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { logger } from '@/lib/logger'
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
 *   │ Basic / Common / …           │  ← stacked preset sections
 *   │ ┌─────┬─────┬─────┐          │
 *   │ │Halo │Spot │Boxes│  …       │
 *   │ └─────┴─────┴─────┘          │
 *   ├──────────────────────────────┤
 *   │ ▸ Calibration                │  ← collapsible sections
 *   │ ▸ AI Tracking                │
 *   └──────────────────────────────┘
 *
 * Replaces the flat icon row of the old VfxToolbar in the clip-edit header.
 */
export function RightPanel({
  disabled = false,
  videoPath = null,
}: {
  disabled?: boolean
  /** Exact path of the selected clip, including clips opened from custom dirs. */
  videoPath?: string | null
}) {
  const { t } = useTranslation()
  // Widen the panel when the calibration section is expanded so the inline
  // pitch picker + schematic have room to be clickable.
  const expanded = useCalibrationStore(s => s.expanded)
  return (
    <aside
      className={cn(
        'flex h-full shrink-0 flex-col border-l border-border bg-workspace/95 text-foreground transition-[width]',
        disabled && 'pointer-events-none opacity-60',
        expanded ? 'w-[26rem]' : 'w-60'
      )}
      aria-label={t('telestration.panel.ariaLabel')}
      aria-disabled={disabled}
    >
      <div className="flex flex-1 flex-col overflow-y-auto">
        <PresetLibrary />
        <Disclosure
          title="calibration"
          icon={Target}
          defaultOpen
          renderStatus={() => <CalibrationStatusPill />}
        >
          <CalibrationBody videoPath={videoPath} />
        </Disclosure>
        <AiTrackingSection videoPath={videoPath} />
      </div>
    </aside>
  )
}

// ─── Categorized preset library ───────────────────────────────────────────

type PresetCategory = 'basic' | 'common' | 'tactics'

interface Preset {
  id: string
  category: PresetCategory
  kind: 'tool'
  icon: LucideIcon
  i18nKey: string
  /** VFX tool armed by this preset. */
  tool?: VfxToolKind
  /** For 'tool' presets that share one tool but seed a different look — the
   *  spotlight tool backs both the Halo (ring) and Spotlight (beam) tiles. */
  variant?: 'ring' | 'beam'
}

// Categories mirror LiveTagPro's tool palette vocabulary so analysts moving
// between tools don't have to relearn naming. Order = display order in tabs.
const CATEGORIES: readonly PresetCategory[] = ['basic', 'common', 'tactics']

/**
 * Halo and Spotlight are two looks of the one player-follow `spotlight` effect
 * (ring vs ring+beam): both place a highlight that can sit statically or ride a
 * clicked player's track, with the same confirm / track / duration / delete bar
 * as the magnifier. They share the `spotlight` tool but keep independent Trail
 * defaults and seed their own `variant`, so they live here rather than being
 * auto-derived once from TOOLS.
 */
const SPOTLIGHT_PRESETS: readonly Preset[] = [
  {
    id: 'halo',
    category: 'common',
    kind: 'tool',
    icon: CircleDashed,
    i18nKey: 'telestration.vfx.halo',
    tool: 'spotlight',
    variant: 'ring',
  },
  {
    id: 'spotlight',
    category: 'common',
    kind: 'tool',
    icon: Flashlight,
    i18nKey: 'telestration.vfx.spotlight',
    tool: 'spotlight',
    variant: 'beam',
  },
]

/**
 * `arrow` and `arc3d` (lob) are excluded because they get the custom arrow
 * tiles below (`ArrowShapeTile`), which share one PPT-style settings popover.
 * Free Form, Text and Timer get matching property-popover tiles with controls
 * suited to their own appearance.
 * `arrow3d` (the carpet arrow) was retired from the toolbar — legacy persisted
 * arrow3d effects still render/select via the TOOLS registry, but no new ones
 * can be created. `spotlight` is excluded because it gets the two `SPOTLIGHT_PRESETS`
 * tiles (Halo / Spotlight) above instead of one auto-derived tile.
 */
const SINGLE_TOOL_KINDS_EXCLUDED: ReadonlySet<VfxEffect['kind']> = new Set([
  'arrow',
  'arrow3d',
  'arc3d',
  'freeForm',
  'spotlight',
  'timer',
  // Tactics uses one explicit ordered list because its shape/property tiles
  // and plain action tiles need to be interleaved predictably.
  'zone',
  'formationArea',
  'visionCone',
  'terrainLine',
  'manMark',
  'movePlayer',
  'text',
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
  ...SINGLE_TOOL_PRESETS,
  ...SPOTLIGHT_PRESETS,
]

/** Explicit tile order within the Common tab (ids not listed keep their
 *  natural order). Other categories are left in registry order. */
const COMMON_TILE_ORDER: Record<string, number> = {
  halo: 0,
  spotlight: 1,
  magnifier: 2,
  linkedRings: 3,
}
function tileOrder(cat: PresetCategory, id: string): number {
  return cat === 'common' ? (COMMON_TILE_ORDER[id] ?? 99) : 0
}

function PresetLibrary() {
  const { t } = useTranslation()
  return (
    <div className="border-b border-border px-1.5 pt-1.5 pb-2">
      {CATEGORIES.map(cat => {
        const items = PRESETS.filter(p => p.category === cat).sort(
          (a, b) => tileOrder(cat, a.id) - tileOrder(cat, b.id)
        )
        const leading =
          cat === 'basic' ? (
            <>
              <li key="arrow-straight">
                <ArrowShapeTile shape="straight" />
              </li>
              <li key="arrow-dribble">
                <ArrowShapeTile shape="dribble" />
              </li>
              <li key="arrow-lob">
                <ArrowShapeTile shape="lob" />
              </li>
              <li key="free-form">
                <ConfigurableToolSettingsTile tool="freeForm" />
              </li>
            </>
          ) : cat === 'tactics' ? (
            <TacticsTiles />
          ) : null
        if (items.length === 0 && !leading) return null
        return (
          <section key={cat} className="mb-2.5 last:mb-0">
            <h3 className="mb-1 px-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
              {t(`telestration.panel.cat.${cat}`)}
            </h3>
            <PresetGrid items={items} leading={leading} />
          </section>
        )
      })}
    </div>
  )
}

function PresetGrid({
  items,
  leading,
}: {
  items: readonly Preset[]
  leading?: ReactNode
}) {
  return (
    <ul className="grid grid-cols-4 gap-1.5">
      {leading}
      {items.map(preset => (
        <li key={preset.id}>
          {preset.variant ? (
            <SpotlightSettingsTile preset={preset} />
          ) : preset.id === 'magnifier' ? (
            <MagnifierSettingsTile preset={preset} />
          ) : preset.id === 'linkedRings' || preset.id === 'manMark' ? (
            <RelationshipSettingsTile kind={preset.id} />
          ) : (
            <PresetTile preset={preset} />
          )}
        </li>
      ))}
    </ul>
  )
}

// ─── Arrow shape tiles (straight / dribble / lob) + shared settings ───────

/** Shared broadcast-safe palette for tool property popovers. */
const COLOR_PRESETS = [
  '#facc15',
  '#22c55e',
  '#3b82f6',
  '#ef4444',
  '#a855f7',
  '#ffffff',
] as const

const MAGNIFIER_ZOOM_PRESETS = [
  {
    value: 1.5,
    i18nKey: 'telestration.vfx.textSizeSmall',
  },
  {
    value: 2,
    i18nKey: 'telestration.vfx.textSizeMedium',
  },
  {
    value: 3,
    i18nKey: 'telestration.vfx.textSizeLarge',
  },
] as const

/** The three arrow shapes, in toolbar order. Straight and dribble are the
 *  `arrow` tool (the store's `activeArrowShape` picks which); lob is `arc3d`.
 *  Each has its own remembered defaults bag under `defaults[shape]`. */
type ArrowShape = 'straight' | 'dribble' | 'lob'

const ARROW_SHAPE_META: Record<
  ArrowShape,
  { icon: LucideIcon; i18nKey: string }
> = {
  straight: { icon: ArrowUpRight, i18nKey: 'telestration.vfx.arrow' },
  dribble: { icon: DribbleArrowIcon, i18nKey: 'telestration.vfx.dribble' },
  lob: { icon: LobArrowIcon, i18nKey: 'telestration.vfx.arc3d' },
}

/** Colour-swatch row that writes to ONE arrow shape's remembered colour. */
function ArrowColorRow({ shape }: { shape: ArrowShape }) {
  const color = useVfxStore(s => s.defaults[shape].color)
  return (
    <ColorPresetRow
      color={color}
      onColor={value =>
        useVfxStore.getState().setArrowDefault(shape, { color: value })
      }
    />
  )
}

function ColorPresetRow({
  color,
  onColor,
  labelKey = 'telestration.vfx.color',
}: {
  color: string
  onColor: (color: string) => void
  labelKey?: string
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">{t(labelKey)}</Label>
      <div className="flex gap-1.5">
        {COLOR_PRESETS.map(hex => (
          <button
            key={hex}
            type="button"
            onClick={() => onColor(hex)}
            aria-label={hex}
            aria-pressed={color.toLowerCase() === hex.toLowerCase()}
            className={cn(
              'h-6 w-6 rounded-full border-2 transition',
              color.toLowerCase() === hex.toLowerCase()
                ? 'scale-110 border-sky-300 ring-2 ring-sky-400 ring-offset-1 ring-offset-panel'
                : 'border-divider-strong hover:border-divider-strong'
            )}
            style={{ backgroundColor: hex }}
          />
        ))}
      </div>
    </div>
  )
}

function ZoneFillStylePreview({
  style,
  color,
}: {
  style: ZoneFillStyle
  color: string
}) {
  const clipId = `zone-fill-${useId().replaceAll(':', '')}`
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6 shrink-0" aria-hidden="true">
      <defs>
        <clipPath id={clipId}>
          <rect x="3" y="3" width="18" height="18" rx="1" />
        </clipPath>
      </defs>
      {style === 'striped' ? (
        <g clipPath={`url(#${clipId})`} fill={color} fillOpacity="0.4">
          <rect x="3" y="3" width="3" height="18" />
          <rect x="9" y="3" width="3" height="18" />
          <rect x="15" y="3" width="3" height="18" />
        </g>
      ) : (
        <rect
          x="3"
          y="3"
          width="18"
          height="18"
          rx="1"
          fill={color}
          fillOpacity="0.4"
        />
      )}
      <rect
        x="3"
        y="3"
        width="18"
        height="18"
        rx="1"
        fill="none"
        stroke="rgba(255,255,255,0.72)"
        strokeWidth="1.4"
      />
    </svg>
  )
}

function ZoneFillStyleRow({
  style,
  color,
  onStyle,
}: {
  style: ZoneFillStyle
  color: string
  onStyle: (style: ZoneFillStyle) => void
}) {
  const { t } = useTranslation()
  const options = [
    {
      value: 'solid',
      label: t('telestration.vfx.zoneFillStyleSolid'),
    },
    {
      value: 'striped',
      label: t('telestration.vfx.zoneFillStyleStriped'),
    },
  ] as const

  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">
        {t('telestration.vfx.zoneFillStyle')}
      </Label>
      <div className="grid grid-cols-2 gap-1.5">
        {options.map(option => {
          const selected = style === option.value
          return (
            <button
              key={option.value}
              type="button"
              onClick={() => onStyle(option.value)}
              aria-label={option.label}
              aria-pressed={selected}
              className={cn(
                'flex h-9 items-center justify-center gap-1 rounded border px-1.5 text-[10px] transition-colors',
                selected
                  ? 'border-sky-500/60 bg-sky-500/10 text-sky-200'
                  : 'border-divider-strong text-muted-foreground hover:border-divider-strong hover:text-foreground'
              )}
            >
              <ZoneFillStylePreview style={option.value} color={color} />
              <span>{option.label}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

function RingStylePreview({
  style,
  color,
}: {
  style: TrackedPlayerRingStyle
  color: string
}) {
  return (
    <svg viewBox="0 0 40 24" className="h-5 w-8 shrink-0" aria-hidden="true">
      {style === 'rise-shadow' ? (
        <>
          <ellipse cx="20" cy="16" rx="13" ry="4.5" fill="rgba(9,9,11,0.28)" />
          <ellipse
            cx="20"
            cy="15"
            rx="14"
            ry="6"
            fill="none"
            stroke={color}
            strokeWidth="2.5"
          />
          <path
            d="M9 15V5M31 15V5"
            stroke={color}
            strokeWidth="1.5"
            strokeLinecap="round"
            opacity="0.55"
          />
        </>
      ) : (
        <>
          <ellipse
            cx="20"
            cy="13"
            rx="14"
            ry="7"
            fill="none"
            stroke={color}
            strokeWidth="3"
            strokeLinecap="round"
            strokeDasharray="7 4"
          />
          <path
            d="M20 13L12 13A8 4 0 0 1 17.5 9.2Z"
            fill="rgba(255,255,255,0.82)"
          />
        </>
      )}
    </svg>
  )
}

/** Primary appearance row shared by all tools that paint player rings. */
function TrackedPlayerRingStyleRow({
  style,
  color,
  onStyle,
}: {
  style: TrackedPlayerRingStyle
  color: string
  onStyle: (style: TrackedPlayerRingStyle) => void
}) {
  const { t } = useTranslation()
  const styles: readonly TrackedPlayerRingStyle[] = [
    'rise-shadow',
    'radar-orbit',
  ]
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">
        {t('telestration.vfx.ringStyle')}
      </Label>
      <div className="grid grid-cols-2 gap-1.5">
        {styles.map(option => {
          const selected = style === option
          const labelKey =
            option === 'rise-shadow'
              ? 'telestration.vfx.ringStyleRiseShadow'
              : 'telestration.vfx.ringStyleRadarOrbit'
          return (
            <button
              key={option}
              type="button"
              onClick={() => onStyle(option)}
              aria-label={t(labelKey)}
              aria-pressed={selected}
              className={cn(
                'flex h-9 items-center justify-center gap-1 rounded border px-1.5 text-[10px] transition-colors',
                selected
                  ? 'border-sky-500/60 bg-sky-500/10 text-sky-200'
                  : 'border-divider-strong text-muted-foreground hover:border-divider-strong hover:text-foreground'
              )}
            >
              <RingStylePreview style={option} color={color} />
              <span>{t(labelKey)}</span>
            </button>
          )
        })}
      </div>
    </div>
  )
}

/** Halo and Spotlight share one effect/default bag but seed different variants
 *  and remember their optional three-second Trail switches independently. */
function SpotlightSettingsTile({ preset }: { preset: Preset }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const spotlight = useVfxStore(s => s.defaults.spotlight)
  const Icon = preset.icon
  const label = t(preset.i18nKey)
  const variant = preset.variant === 'beam' ? 'beam' : 'ring'
  const trailEnabled = spotlight.trailEnabled[variant]
  const active = selectedTool === 'spotlight' && spotlight.variant === variant

  const onTileClick = () => {
    const store = useVfxStore.getState()
    store.setSpotlightVariant(variant)
    store.setTool('spotlight')
    setOpen(true)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={onTileClick}
          aria-pressed={active}
          title={label}
          className={cn(
            'group flex aspect-square w-full flex-col items-center justify-center gap-0.5 rounded-md border text-[9px] transition-colors',
            active
              ? 'border-sky-500/60 bg-sky-500/10 text-sky-200 shadow-[0_0_0_1px_rgba(56,189,248,0.18)_inset]'
              : 'border-border bg-panel/60 text-foreground hover:border-divider-strong hover:bg-panel-hover hover:text-foreground'
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4 transition-colors',
              active
                ? 'text-sky-300'
                : 'text-muted-foreground group-hover:text-foreground'
            )}
          />
          <span className="max-w-full truncate px-0.5 text-center leading-tight">
            {label}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        className="w-60 border-border bg-panel text-foreground"
      >
        <div className="space-y-3">
          <TrackedPlayerRingStyleRow
            style={spotlight.ringStyle[variant]}
            color={spotlight.color[variant]}
            onStyle={style =>
              useVfxStore.getState().setSpotlightRingStyle(variant, style)
            }
          />
          <ColorPresetRow
            color={spotlight.color[variant]}
            onColor={color =>
              useVfxStore.getState().setSpotlightColor(variant, color)
            }
          />
          <div
            className={cn(
              'flex items-center justify-between gap-3 rounded border px-2.5 py-2 transition-colors',
              trailEnabled
                ? 'border-sky-500/60 bg-sky-500/10'
                : 'border-border bg-workspace/40 hover:border-divider-strong'
            )}
          >
            <div className="min-w-0">
              <Label
                className={cn(
                  'text-xs transition-colors',
                  trailEnabled ? 'text-sky-300' : 'text-foreground'
                )}
              >
                {t('telestration.vfx.trail')}
              </Label>
              <p
                className={cn(
                  'mt-0.5 text-[10px] leading-tight transition-colors',
                  trailEnabled ? 'text-sky-400/70' : 'text-foreground-subtle'
                )}
              >
                {t('telestration.vfx.trailHint', {
                  seconds: DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS / 1000,
                })}
              </p>
            </div>
            <Switch
              className="data-[state=checked]:bg-sky-500 focus-visible:ring-sky-500/35"
              size="sm"
              checked={trailEnabled}
              onCheckedChange={enabled =>
                useVfxStore
                  .getState()
                  .setSpotlightTrailEnabled(variant, enabled)
              }
              aria-label={t('telestration.vfx.trail')}
            />
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}

function MagnifierSettingsTile({ preset }: { preset: Preset }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const color = useVfxStore(s => s.defaults.magnifier.color)
  const zoom = useVfxStore(s => s.defaults.magnifier.zoom)
  const Icon = preset.icon
  const label = t(preset.i18nKey)
  const active = selectedTool === preset.tool

  const onTileClick = () => {
    if (preset.tool) useVfxStore.getState().setTool(preset.tool)
    setOpen(true)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={onTileClick}
          aria-pressed={active}
          title={label}
          className={cn(
            'group flex aspect-square w-full flex-col items-center justify-center gap-0.5 rounded-md border text-[9px] transition-colors',
            active
              ? 'border-sky-500/60 bg-sky-500/10 text-sky-200 shadow-[0_0_0_1px_rgba(56,189,248,0.18)_inset]'
              : 'border-border bg-panel/60 text-foreground hover:border-divider-strong hover:bg-panel-hover hover:text-foreground'
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4 transition-colors',
              active
                ? 'text-sky-300'
                : 'text-muted-foreground group-hover:text-foreground'
            )}
          />
          <span className="max-w-full truncate px-0.5 text-center leading-tight">
            {label}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        className="w-60 border-border bg-panel text-foreground"
      >
        <div className="space-y-3">
          <ColorPresetRow
            color={color}
            onColor={next =>
              useVfxStore.getState().setMagnifierDefault({ color: next })
            }
          />
          <MagnifierZoomPresetRow zoom={zoom} />
        </div>
      </PopoverContent>
    </Popover>
  )
}

function MagnifierZoomPresetRow({ zoom }: { zoom: number }) {
  const { t } = useTranslation()
  const selected = MAGNIFIER_ZOOM_PRESETS.reduce((nearest, preset) =>
    Math.abs(preset.value - zoom) < Math.abs(nearest.value - zoom)
      ? preset
      : nearest
  ).value

  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">
        {t('telestration.vfx.magnifierZoom')}
      </Label>
      <div className="grid grid-cols-3 gap-1">
        {MAGNIFIER_ZOOM_PRESETS.map(preset => (
          <button
            key={preset.value}
            type="button"
            onClick={() =>
              useVfxStore.getState().setMagnifierDefault({ zoom: preset.value })
            }
            aria-label={`${t(preset.i18nKey)} ${preset.value}×`}
            aria-pressed={selected === preset.value}
            className={cn(
              'flex h-11 flex-col items-center justify-center rounded border text-[10px] transition-colors',
              selected === preset.value
                ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                : 'border-divider-strong text-muted-foreground hover:text-foreground'
            )}
          >
            <span>{t(preset.i18nKey)}</span>
            <span className="text-[9px] opacity-75">{preset.value}×</span>
          </button>
        ))}
      </div>
    </div>
  )
}

type ConfigurableTool = 'freeForm' | 'text' | 'timer'

const CONFIGURABLE_TOOL_META: Record<
  ConfigurableTool,
  { icon: LucideIcon; i18nKey: string }
> = {
  freeForm: { icon: Pencil, i18nKey: 'telestration.vfx.freeForm' },
  text: {
    icon: TOOLS.text.icon,
    i18nKey: 'telestration.vfx.text',
  },
  timer: { icon: Timer, i18nKey: 'telestration.vfx.timer' },
}

const FONT_SIZE_PRESETS = [
  {
    value: 16,
    i18nKey: 'telestration.vfx.textSizeSmall',
  },
  {
    value: 24,
    i18nKey: 'telestration.vfx.textSizeMedium',
  },
  {
    value: 32,
    i18nKey: 'telestration.vfx.textSizeLarge',
  },
] as const

/**
 * Free Form, Text and Timer mirror the arrow tile interaction: clicking arms
 * the tool and opens a small property popover. Each tool owns remembered
 * defaults, so changing one annotation never changes either of the others.
 */
function ConfigurableToolSettingsTile({ tool }: { tool: ConfigurableTool }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const color = useVfxStore(s =>
    tool === 'freeForm'
      ? s.defaults.freeForm.color
      : tool === 'text'
        ? s.defaults.text.color
        : s.defaults.timer.color
  )
  const size = useVfxStore(s =>
    tool === 'freeForm'
      ? s.defaults.freeForm.width
      : tool === 'text'
        ? s.defaults.text.fontSize
        : s.defaults.timer.fontSize
  )
  const { icon: Icon, i18nKey } = CONFIGURABLE_TOOL_META[tool]
  const label = t(i18nKey)
  const active = selectedTool === tool

  const onTileClick = () => {
    useVfxStore.getState().setTool(tool)
    setOpen(true)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={onTileClick}
          aria-pressed={active}
          title={label}
          className={cn(
            'group flex aspect-square w-full flex-col items-center justify-center gap-0.5 rounded-md border text-[9px] transition-colors',
            active
              ? 'border-sky-500/60 bg-sky-500/10 text-sky-200 shadow-[0_0_0_1px_rgba(56,189,248,0.18)_inset]'
              : 'border-border bg-panel/60 text-foreground hover:border-divider-strong hover:bg-panel-hover hover:text-foreground'
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4 transition-colors',
              active
                ? 'text-sky-300'
                : 'text-muted-foreground group-hover:text-foreground'
            )}
          />
          <span className="max-w-full truncate px-0.5 text-center leading-tight">
            {label}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        className="w-60 border-border bg-panel text-foreground"
      >
        <div className="space-y-3">
          <ColorPresetRow
            color={color}
            onColor={value => {
              const store = useVfxStore.getState()
              if (tool === 'freeForm') {
                store.setFreeFormDefault({ color: value })
              } else if (tool === 'text') {
                store.setTextDefault({ color: value })
              } else {
                store.setTimerDefault({ color: value })
              }
            }}
          />
          {tool === 'freeForm' ? (
            <StrokeWidthPresetRow
              width={size}
              onWidth={width =>
                useVfxStore.getState().setFreeFormDefault({ width })
              }
            />
          ) : (
            <FontSizePresetRow
              fontSize={size}
              onFontSize={fontSize => {
                const store = useVfxStore.getState()
                if (tool === 'text') store.setTextDefault({ fontSize })
                else store.setTimerDefault({ fontSize })
              }}
            />
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function StrokeWidthPresetRow({
  width,
  onWidth,
}: {
  width: number
  onWidth: (width: number) => void
}) {
  const { t } = useTranslation()
  const widthKey = nearestWidthKey(width)
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">
        {t('telestration.vfx.strokeWidth')}
      </Label>
      <div className="grid grid-cols-3 gap-1">
        {ARROW_WIDTH_PRESETS.map(preset => (
          <button
            key={preset.key}
            type="button"
            onClick={() => onWidth(preset.width)}
            aria-pressed={widthKey === preset.key}
            className={cn(
              'flex h-8 items-center justify-center rounded border text-[11px] transition-colors',
              widthKey === preset.key
                ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                : 'border-divider-strong text-muted-foreground hover:border-divider-strong hover:text-foreground'
            )}
          >
            {t(preset.i18nKey)}
          </button>
        ))}
      </div>
    </div>
  )
}

function FontSizePresetRow({
  fontSize,
  onFontSize,
}: {
  fontSize: number
  onFontSize: (fontSize: number) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-muted-foreground">
        {t('telestration.vfx.textSize')}
      </Label>
      <div className="grid grid-cols-3 gap-1">
        {FONT_SIZE_PRESETS.map(preset => (
          <button
            key={preset.value}
            type="button"
            onClick={() => onFontSize(preset.value)}
            aria-pressed={fontSize === preset.value}
            aria-label={`${preset.value}px`}
            className={cn(
              'flex h-8 items-center justify-center rounded border text-[11px] transition-colors',
              fontSize === preset.value
                ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                : 'border-divider-strong text-muted-foreground hover:border-divider-strong hover:text-foreground'
            )}
          >
            {t(preset.i18nKey)}
          </button>
        ))}
      </div>
    </div>
  )
}

// ─── Tactics tool tiles (shape / relationship / annotation tools) ─────────

/** Shape tools in Tactics that render a settings popover. */
type ShapeTileKind = 'terrainLine' | 'zone' | 'formationArea' | 'visionCone'

type TacticsTileKind =
  | ShapeTileKind
  | 'manMark'
  | 'movePlayer'
  | 'text'
  | 'timer'

/** Stable product order for the merged Shapes + Analysis category. */
const TACTICS_TILE_KINDS: readonly TacticsTileKind[] = [
  'zone',
  'formationArea',
  'manMark',
  'movePlayer',
  'visionCone',
  'terrainLine',
  'text',
  'timer',
]

function plainTacticsPreset(kind: 'movePlayer'): Preset {
  const descriptor = TOOLS[kind]
  return {
    id: descriptor.kind,
    category: 'tactics',
    kind: 'tool',
    icon: descriptor.icon,
    i18nKey: descriptor.i18nKey,
    tool: descriptor.toolMode,
  }
}

function TacticsTiles() {
  return (
    <>
      {TACTICS_TILE_KINDS.map(kind => {
        let tile: ReactNode
        switch (kind) {
          case 'zone':
          case 'formationArea':
          case 'visionCone':
          case 'terrainLine':
            tile = <ShapeToolSettingsTile kind={kind} />
            break
          case 'manMark':
            tile = <RelationshipSettingsTile kind="manMark" />
            break
          case 'movePlayer':
            tile = <PresetTile preset={plainTacticsPreset(kind)} />
            break
          case 'text':
            tile = <ConfigurableToolSettingsTile tool="text" />
            break
          case 'timer':
            tile = <ConfigurableToolSettingsTile tool="timer" />
            break
        }
        return <li key={kind}>{tile}</li>
      })}
    </>
  )
}

/**
 * A shape-oriented Tactics tile (terrain line / zone /
 * formation area / vision cone). Like the arrow tiles it arms the tool and
 * drops a property popover — a colour row plus the control suited to the shape:
 * independent border/shine colours plus measurement toggles for Zone,
 * distance for Formation Area, and colour-only for Terrain Line/Vision Cone.
 * Area fills use the shared fixed 40% opacity.
 */
function ShapeToolSettingsTile({ kind }: { kind: ShapeTileKind }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const terrain = useVfxStore(s => s.defaults.terrainLine)
  const zone = useVfxStore(s => s.defaults.zone)
  const formation = useVfxStore(s => s.defaults.formationArea)
  const vision = useVfxStore(s => s.defaults.visionCone)

  const descriptor = TOOLS[kind]
  const Icon = descriptor.icon
  const label = t(descriptor.i18nKey)
  const active = selectedTool === descriptor.toolMode

  // Each shape's colour + its colour setter, keyed by kind. Reading the whole
  // per-kind bag above keeps this a plain lookup (no conditional hooks).
  const color =
    kind === 'terrainLine'
      ? terrain.color
      : kind === 'zone'
        ? zone.color
        : kind === 'formationArea'
          ? formation.color
          : vision.color

  const setColor = (value: string) => {
    const store = useVfxStore.getState()
    switch (kind) {
      case 'terrainLine':
        store.setTerrainLineDefault({ color: value })
        break
      case 'zone':
        store.setZoneDefault({ color: value })
        break
      case 'formationArea':
        store.setFormationDefault({ color: value })
        break
      case 'visionCone':
        store.setVisionConeDefault({ color: value })
        break
    }
  }

  const onTileClick = () => {
    useVfxStore.getState().setTool(descriptor.toolMode)
    setOpen(true)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={onTileClick}
          aria-pressed={active}
          title={label}
          className={cn(
            'group flex aspect-square w-full flex-col items-center justify-center gap-0.5 rounded-md border text-[9px] transition-colors',
            active
              ? 'border-sky-500/60 bg-sky-500/10 text-sky-200 shadow-[0_0_0_1px_rgba(56,189,248,0.18)_inset]'
              : 'border-border bg-panel/60 text-foreground hover:border-divider-strong hover:bg-panel-hover hover:text-foreground'
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4 transition-colors',
              active
                ? 'text-sky-300'
                : 'text-muted-foreground group-hover:text-foreground'
            )}
          />
          <span className="max-w-full truncate px-0.5 text-center leading-tight">
            {label}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        className="w-60 border-border bg-panel text-foreground"
      >
        <div className="space-y-3">
          {kind === 'zone' && (
            <ZoneFillStyleRow
              style={zone.fillStyle}
              color={zone.color}
              onStyle={fillStyle =>
                useVfxStore.getState().setZoneDefault({ fillStyle })
              }
            />
          )}
          {kind === 'formationArea' && (
            <TrackedPlayerRingStyleRow
              style={formation.ringStyle}
              color={formation.color}
              onStyle={ringStyle =>
                useVfxStore.getState().setFormationDefault({ ringStyle })
              }
            />
          )}
          <ColorPresetRow
            color={color}
            onColor={setColor}
            labelKey={
              kind === 'zone'
                ? 'telestration.vfx.zoneFillColor'
                : 'telestration.vfx.color'
            }
          />
          {kind === 'zone' && (
            <>
              <ColorPresetRow
                color={zone.strokeColor}
                onColor={strokeColor =>
                  useVfxStore.getState().setZoneDefault({ strokeColor })
                }
                labelKey="telestration.vfx.zoneBorderColor"
              />
              <ColorPresetRow
                color={zone.shineColor}
                onColor={shineColor =>
                  useVfxStore.getState().setZoneDefault({ shineColor })
                }
                labelKey="telestration.vfx.zoneShineColor"
              />
            </>
          )}
          {kind === 'zone' && (
            <>
              <DistanceDisplayControl
                showDistance={zone.showDistance}
                onShowDistance={showDistance =>
                  useVfxStore.getState().setZoneDefault({ showDistance })
                }
                accent="sky"
              />
              <DistanceDisplayControl
                showDistance={zone.showArea}
                onShowDistance={showArea =>
                  useVfxStore.getState().setZoneDefault({ showArea })
                }
                accent="sky"
                labelKey="telestration.vfx.zoneShowArea"
              />
            </>
          )}
          {kind === 'formationArea' && (
            <DistanceDisplayControl
              showDistance={formation.showDistance}
              onShowDistance={showDistance =>
                useVfxStore.getState().setFormationDefault({ showDistance })
              }
              accent="sky"
            />
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * One of the three arrow tiles (straight / dribble / lob). Clicking it
 * activates the matching tool and drops its settings popover (head / line
 * style / width / colour). Each tile reads and writes its OWN remembered
 * preferences bag, so tuning the lob never disturbs the straight arrow. The
 * shape is the tile's identity: straight and dribble are the `arrow` tool
 * (via `activeArrowShape`); lob is `arc3d`.
 */
function ArrowShapeTile({ shape }: { shape: ArrowShape }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const activeArrowShape = useVfxStore(s => s.activeArrowShape)
  const head = useVfxStore(s => s.defaults[shape].head)
  const dashed = useVfxStore(s => s.defaults[shape].dashed)
  const width = useVfxStore(s => s.defaults[shape].width)
  const shine = useVfxStore(s => s.defaults[shape].shine)
  const showDistance = useVfxStore(s => s.defaults[shape].showDistance)

  const active =
    shape === 'lob'
      ? selectedTool === 'arc3d'
      : selectedTool === 'arrow' && activeArrowShape === shape

  const { icon: Icon, i18nKey } = ARROW_SHAPE_META[shape]
  const label = t(i18nKey)

  const onTileClick = () => {
    const store = useVfxStore.getState()
    if (shape === 'lob') {
      store.setTool('arc3d')
    } else {
      store.setActiveArrowShape(shape)
      store.setTool('arrow')
    }
    setOpen(true)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={onTileClick}
          aria-pressed={active}
          title={label}
          className={cn(
            'group flex aspect-square w-full flex-col items-center justify-center gap-0.5 rounded-md border text-[9px] transition-colors',
            active
              ? 'border-sky-500/60 bg-sky-500/10 text-sky-200 shadow-[0_0_0_1px_rgba(56,189,248,0.18)_inset]'
              : 'border-border bg-panel/60 text-foreground hover:border-divider-strong hover:bg-panel-hover hover:text-foreground'
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4 transition-colors',
              active
                ? 'text-sky-300'
                : 'text-muted-foreground group-hover:text-foreground'
            )}
          />
          <span className="max-w-full truncate px-0.5 text-center leading-tight">
            {label}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        className="w-60 border-border bg-panel text-foreground"
      >
        <div className="space-y-3">
          <ArrowLookControls
            head={head}
            dashed={dashed}
            width={width}
            onHead={h =>
              useVfxStore.getState().setArrowDefault(shape, { head: h })
            }
            onDashed={d =>
              useVfxStore.getState().setArrowDefault(shape, { dashed: d })
            }
            onWidth={w =>
              useVfxStore.getState().setArrowDefault(shape, { width: w })
            }
            accent="sky"
            // Lob is always single-headed — no arrowhead control.
            showHead={shape !== 'lob'}
          />
          <ArrowColorRow shape={shape} />
          <ShineControls
            value={shine}
            onChange={s =>
              useVfxStore.getState().setArrowDefault(shape, { shine: s })
            }
            accent="sky"
          />
          <DistanceDisplayControl
            showDistance={showDistance}
            onShowDistance={show =>
              useVfxStore
                .getState()
                .setArrowDefault(shape, { showDistance: show })
            }
            accent="sky"
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}

type RelationshipToolKind = 'linkedRings' | 'manMark'

/** Linked Rings and Man Marking gain compact property popovers whose final row
 * mirrors the Basic Arrow distance control; Linked Rings also owns its colour. */
function RelationshipSettingsTile({ kind }: { kind: RelationshipToolKind }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const linkedColor = useVfxStore(s => s.defaults.linkedRings.color)
  const linkedStyle = useVfxStore(s => s.defaults.linkedRings.ringStyle)
  const manMarkStyle = useVfxStore(s => s.defaults.manMark.ringStyle)
  const showDistance = useVfxStore(s =>
    kind === 'linkedRings'
      ? s.defaults.linkedRings.showDistance
      : s.defaults.manMark.showDistance
  )
  const descriptor = TOOLS[kind]
  const Icon = descriptor.icon
  const label = t(descriptor.i18nKey)
  const active = selectedTool === descriptor.toolMode

  const onTileClick = () => {
    useVfxStore.getState().setTool(descriptor.toolMode)
    setOpen(true)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={onTileClick}
          aria-pressed={active}
          title={label}
          className={cn(
            'group flex aspect-square w-full flex-col items-center justify-center gap-0.5 rounded-md border text-[9px] transition-colors',
            active
              ? 'border-sky-500/60 bg-sky-500/10 text-sky-200 shadow-[0_0_0_1px_rgba(56,189,248,0.18)_inset]'
              : 'border-border bg-panel/60 text-foreground hover:border-divider-strong hover:bg-panel-hover hover:text-foreground'
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4 transition-colors',
              active
                ? 'text-sky-300'
                : 'text-muted-foreground group-hover:text-foreground'
            )}
          />
          <span className="max-w-full truncate px-0.5 text-center leading-tight">
            {label}
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="start"
        className="w-60 border-border bg-panel text-foreground"
      >
        <div className="space-y-3">
          <TrackedPlayerRingStyleRow
            style={kind === 'linkedRings' ? linkedStyle : manMarkStyle}
            color={kind === 'linkedRings' ? linkedColor : '#f87171'}
            onStyle={ringStyle => {
              const store = useVfxStore.getState()
              if (kind === 'linkedRings') {
                store.setLinkedRingsDefault({ ringStyle })
              } else {
                store.setManMarkDefault({ ringStyle })
              }
            }}
          />
          {kind === 'linkedRings' && (
            <ColorPresetRow
              color={linkedColor}
              onColor={color =>
                useVfxStore.getState().setLinkedRingsDefault({ color })
              }
            />
          )}
          <DistanceDisplayControl
            showDistance={showDistance}
            onShowDistance={next => {
              const store = useVfxStore.getState()
              if (kind === 'linkedRings') {
                store.setLinkedRingsDefault({ showDistance: next })
              } else {
                store.setManMarkDefault({ showDistance: next })
              }
            }}
            accent="sky"
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}

function PresetTile({ preset }: { preset: Preset }) {
  const { t } = useTranslation()
  const Icon = preset.icon

  const selectedTool = useVfxStore(s => s.selectedTool)
  const spotlightVariant = useVfxStore(s => s.defaults.spotlight.variant)
  const isToolActive =
    preset.tool !== undefined &&
    selectedTool === preset.tool &&
    // Halo/Spotlight share the spotlight tool — only the tile whose variant is
    // armed reads as active.
    (preset.variant === undefined || spotlightVariant === preset.variant)
  const active = isToolActive

  const onClick = () => {
    if (preset.tool) {
      const tool = preset.tool
      const store = useVfxStore.getState()
      if (preset.variant) store.setSpotlightVariant(preset.variant)
      // Toggle off only when the same tool AND (for shared-tool tiles) the same
      // variant is already active; otherwise (re)arm this tile.
      const alreadyActive =
        selectedTool === tool &&
        (preset.variant === undefined || spotlightVariant === preset.variant)
      store.setTool(alreadyActive ? 'none' : tool)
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
          : 'border-border bg-panel/60 text-foreground hover:border-divider-strong hover:bg-panel-hover hover:text-foreground'
      )}
    >
      <Icon
        className={cn(
          'h-4 w-4 transition-colors',
          active
            ? 'text-sky-300'
            : 'text-muted-foreground group-hover:text-foreground'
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
    <section className="border-b border-border last:border-b-0">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-panel-hover/60"
      >
        <ChevronRight
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-foreground-subtle transition-transform',
            open && 'rotate-90 text-foreground'
          )}
        />
        <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <span className="flex-1 truncate">
          {t(`telestration.panel.section.${title}`)}
        </span>
        {renderStatus && <span className="shrink-0">{renderStatus()}</span>}
      </button>
      {open && (
        <div className="border-t border-border/60 px-3 py-2.5">{children}</div>
      )}
    </section>
  )
}

// ─── AI Tracking section ──────────────────────────────────────────────────

/**
 * The current clip's field-detection → player-detection gate, re-evaluated
 * whenever something that can move it changes: clip switch, calibration
 * confidence / status, and a tracking job starting or ending. `null` while
 * unknown (no clip, first evaluation in flight, or an IPC failure — the panel
 * then falls back to its plain idle copy rather than offering a start).
 */
function useTrackingGate(): TrackingGate | null {
  const projectId = useProjectStore(s => s.currentProject?.id ?? null)
  const videoId = useCalibrationStore(s => s.videoId)
  const confidence = useCalibrationStore(s => s.confidence)
  const status = useCalibrationStore(s => s.status)
  const isRunning = useTrackingStore(s => s.aiTracking.isRunning)
  const [result, setResult] = useState<{
    key: string
    gate: TrackingGate | null
  } | null>(null)
  const key = projectId && videoId ? `${projectId}/${videoId}` : null

  useEffect(() => {
    if (!projectId || !videoId) return
    const evaluatedKey = `${projectId}/${videoId}`
    let cancelled = false
    // `confidence`, `status` and `isRunning` are not read here; they are the
    // triggers. The gate itself recomputes confidence from the database.
    void evaluateTrackingGate({ projectId, videoId })
      .then(gate => {
        if (!cancelled) setResult({ key: evaluatedKey, gate })
      })
      .catch((error: unknown) => {
        logger.warn('[telestration] tracking gate evaluation failed', {
          error,
        })
        if (!cancelled) setResult({ key: evaluatedKey, gate: null })
      })
    return () => {
      cancelled = true
    }
  }, [projectId, videoId, confidence, status, isRunning])

  return result && result.key === key ? result.gate : null
}

function AiTrackingSection({ videoPath }: { videoPath: string | null }) {
  const gate = useTrackingGate()
  return (
    <Disclosure
      title="aiTracking"
      icon={Sparkles}
      defaultOpen
      renderStatus={() => <AiTrackingStatusPill gate={gate} />}
    >
      <AiTrackingBody gate={gate} videoPath={videoPath} />
    </Disclosure>
  )
}

function AiTrackingStatusPill({ gate }: { gate: TrackingGate | null }) {
  const { t } = useTranslation()
  const stateRunning = useTrackingStore(s => s.aiTracking.isRunning)
  const stateProjectId = useTrackingStore(s => s.aiTracking.projectId)
  const stateVideoId = useTrackingStore(s => s.aiTracking.videoId)
  const stateProgress = useTrackingStore(s => s.aiTracking.progress)
  const stateTotalFrames = useTrackingStore(s => s.aiTracking.totalFrames)
  const stateError = useTrackingStore(s => s.aiTracking.error)
  const projectId = useProjectStore(s => s.currentProject?.id ?? null)
  const videoId = useCalibrationStore(s => s.videoId)
  const isCurrentScope =
    stateProjectId === projectId && stateVideoId === videoId
  const isRunning = isCurrentScope && stateRunning
  const progress = isCurrentScope ? stateProgress : 0
  const totalFrames = isCurrentScope ? stateTotalFrames : 0
  const error = isCurrentScope ? stateError : null

  // Whether THIS clip already has AI tracking persisted from an earlier
  // session. `totalFrames > 0` only covers runs made this session, so a
  // re-opened clip that was tracked before would otherwise fall through to
  // "—". Query the DuckDB existence check on clip switch (and after a job
  // finishes) so the ✓ persists across sessions.
  const [persistedTracked, setPersistedTracked] = useState(false)
  useEffect(() => {
    const projectId = useProjectStore.getState().currentProject?.id
    let cancelled = false
    // Resolve to a boolean either way, and set state only inside the async
    // callback (never synchronously in the effect body) to avoid render
    // cascades.
    const check =
      projectId && videoId
        ? commands
            .hasAiTrackingForVideo(projectId, videoId)
            .then(res => res.status === 'ok' && res.data === true)
        : Promise.resolve(false)
    void check.then(tracked => {
      if (!cancelled) setPersistedTracked(tracked)
    })
    return () => {
      cancelled = true
    }
  }, [videoId, isRunning])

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
  if (totalFrames > 0 || persistedTracked) {
    // Tracked this session, or already persisted from an earlier one —
    // confirm with a static badge.
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
        ✓
      </span>
    )
  }
  if (gate?.state === 'below-threshold') {
    // Withheld by the field-detection gate — visible even when the section
    // is collapsed, so the analyst knows there is a decision waiting.
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-300">
        <Hourglass className="h-2.5 w-2.5" />
        {t('telestration.panel.ai.waiting')}
      </span>
    )
  }
  // Idle — never ran this session. Show a muted "—" so the user knows the
  // pill component itself is wired (just no job yet), not missing.
  return (
    <span className="inline-flex items-center rounded-full bg-panel-raised px-2 py-0.5 text-[10px] font-medium text-foreground-subtle">
      —
    </span>
  )
}

function AiTrackingBody({
  gate,
  videoPath,
}: {
  gate: TrackingGate | null
  videoPath: string | null
}) {
  const { t } = useTranslation()
  const [starting, setStarting] = useState(false)
  const stateRunning = useTrackingStore(s => s.aiTracking.isRunning)
  const stateProjectId = useTrackingStore(s => s.aiTracking.projectId)
  const stateVideoId = useTrackingStore(s => s.aiTracking.videoId)
  const stateProgress = useTrackingStore(s => s.aiTracking.progress)
  const stateCurrentFrame = useTrackingStore(s => s.aiTracking.currentFrame)
  const stateTotalFrames = useTrackingStore(s => s.aiTracking.totalFrames)
  const backend = useTrackingStore(s => s.aiTracking.backend)
  const stateError = useTrackingStore(s => s.aiTracking.error)
  const projectId = useProjectStore(s => s.currentProject?.id ?? null)
  const videoId = useCalibrationStore(s => s.videoId)
  const isCurrentScope =
    stateProjectId === projectId && stateVideoId === videoId
  const isRunning = isCurrentScope && stateRunning
  const progress = isCurrentScope ? stateProgress : 0
  const currentFrame = isCurrentScope ? stateCurrentFrame : 0
  const totalFrames = isCurrentScope ? stateTotalFrames : 0
  const error = isCurrentScope ? stateError : null

  if (error) {
    return (
      <p className="text-xs leading-relaxed text-red-300">
        <span className="font-medium">{t('telestration.panel.ai.failed')}</span>
        <br />
        <span className="text-red-200/80">{error}</span>
      </p>
    )
  }

  // The analyst overrides the confidence threshold — the only gate a click is
  // allowed to bypass. `startTrackingManually` re-evaluates first, so a stale
  // render can never start a clip that has since become ineligible.
  const handleStartAnyway = async () => {
    const project = useProjectStore.getState().currentProject
    if (!project || !videoId || !videoPath) return
    setStarting(true)
    try {
      await startTrackingManually({
        projectId: project.id,
        videoId,
        videoPath,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.warn('[telestration] manual tracking start failed', {
        error: message,
      })
      toast.error(t('telestration.panel.ai.failed'), { description: message })
    } finally {
      setStarting(false)
    }
  }

  if (!isRunning && totalFrames === 0) {
    if (gate?.state === 'below-threshold') {
      const threshold = Math.round(AUTO_TRACK_CONFIDENCE * 100)
      return (
        <div className="space-y-2">
          <div className="space-y-0.5 text-xs">
            <p className="text-amber-300/90">
              {t('telestration.panel.ai.waitingOnField')}
            </p>
            <p className="font-mono text-[10px] tabular-nums text-foreground-subtle">
              {t('telestration.panel.ai.fieldConfidence', {
                // Floor, not round: 89.7% must not read as the 90% it misses.
                confidence: Math.floor(gate.confidence * 100),
                threshold,
              })}
            </p>
          </div>
          {/* Secondary style on purpose: the primary action stays improving
              the field detection (Auto map, above); this is the way round. */}
          <button
            type="button"
            onClick={() => void handleStartAnyway()}
            disabled={starting}
            className="inline-flex w-full items-center justify-center gap-1 rounded-md bg-panel-raised px-2 py-1.5 text-[11px] font-medium text-foreground transition hover:bg-panel-hover disabled:cursor-not-allowed disabled:text-foreground-subtle"
          >
            {starting ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Play className="h-3 w-3" />
            )}
            {t('telestration.panel.ai.startAnyway')}
          </button>
          <p className="text-[10px] leading-tight text-foreground-subtle">
            {t('telestration.panel.ai.startAnywayHint')}
          </p>
        </div>
      )
    }
    if (gate?.state === 'needs-field-track') {
      return (
        <p className="text-xs leading-relaxed text-amber-300/90">
          {t('aiTracking.needsFieldTrack')}
        </p>
      )
    }
    if (gate?.state === 'already-tracked') {
      return (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t('telestration.panel.ai.done')}
        </p>
      )
    }
    return (
      <p className="text-xs leading-relaxed text-foreground-subtle">
        {t('telestration.panel.ai.idle', {
          threshold: Math.round(AUTO_TRACK_CONFIDENCE * 100),
        })}
      </p>
    )
  }

  const pct = Math.round(progress)
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="text-muted-foreground">
          {isRunning
            ? t('telestration.panel.ai.running')
            : t('telestration.panel.ai.done')}
        </span>
        <span className="font-mono tabular-nums text-foreground">{pct}%</span>
      </div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-panel-raised">
        <div
          className={cn(
            'h-full transition-all',
            isRunning ? 'bg-sky-500' : 'bg-emerald-500'
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
      <div className="flex items-center justify-between font-mono text-[10px] tabular-nums text-foreground-subtle">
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
    <span className="inline-flex items-center rounded-full bg-panel-raised px-2 py-0.5 text-[10px] font-medium text-foreground-subtle">
      —
    </span>
  )
}

/** Why a review span was listed → its hint string. */
const REVIEW_KIND_KEYS: Record<ReviewKind, string> = {
  gap: 'telestration.panel.calibration.reviewGap',
  frozen: 'telestration.panel.calibration.reviewFrozen',
  weak: 'telestration.panel.calibration.reviewWeak',
}

function CalibrationBody({ videoPath }: { videoPath: string | null }) {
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

  // Calibration keyframes (moving-camera time anchors): the sparse rows, i.e.
  // manual saves — plus, in older projects, results of the retired single-frame
  // Auto map (today's Auto map writes a dense per-frame track, which is not
  // listed). Refreshes on clip change and on every write to stored calibration
  // (`calibrationEpoch`) — not on status, which stays `manual` across repeated
  // manual saves.
  //
  // Interleaved with them: the Auto map stretches worth a look (no calibration,
  // a held pose, or confidence well below the clip's own level), minus what
  // corrections already cover — so fixing one makes it shrink or vanish.
  const calibrationEpoch = useCalibrationStore(s => s.calibrationEpoch)
  const [keyframes, setKeyframes] = useState<CalibrationKeyframe[]>([])
  const [review, setReview] = useState<ReviewReport>({ spans: [], total: 0 })
  const refreshKeyframes = useCallback(async () => {
    const project = useProjectStore.getState().currentProject
    const vid = useCalibrationStore.getState().videoId
    if (!project || !vid) {
      setKeyframes([])
      setReview({ spans: [], total: 0 })
      return
    }
    const [kfRes, reviewRes] = await Promise.all([
      commands.listCalibrationKeyframes(project.id, vid),
      commands.listCalibrationReviewSpans(project.id, vid),
    ])
    if (kfRes.status === 'ok') setKeyframes(kfRes.data)
    if (reviewRes.status === 'ok') {
      setReview(reviewRes.data)
    } else {
      logger.warn('[calibration] review spans failed', {
        error: reviewRes.error,
      })
    }
  }, [])
  useEffect(() => {
    // Legitimate data-fetch effect: the keyframe list comes from the backend
    // on clip change / after a write — it isn't derivable during render, and
    // setKeyframes runs after the async load resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshKeyframes()
  }, [videoId, calibrationEpoch, refreshKeyframes])
  const handleDeleteKeyframe = async (timeMs: number) => {
    const project = useProjectStore.getState().currentProject
    if (!project || !videoId) return
    const res = await commands.deleteCalibrationKeyframe(
      project.id,
      videoId,
      timeMs
    )
    if (res.status === 'error') {
      logger.warn('[calibration] keyframe delete failed', { error: res.error })
      toast.error(t('telestration.panel.calibration.deleteKeyframeFailed'), {
        description: res.error.message,
      })
    }
    // The overlay interpolates across keyframes too, so it refetches as well.
    useCalibrationStore.getState().bumpCalibrationEpoch()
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
  const bumpCalibrationEpoch = useCalibrationStore(s => s.bumpCalibrationEpoch)
  /** Bumped by every cleanup so a registration still in flight across an
   *  `await listen(...)` can tell that it has been abandoned. Without it the
   *  listeners registered between the awaits were invisible to
   *  `cleanupTrackListeners` (the array was only assigned after the last one
   *  resolved), so switching clips or unmounting mid-setup leaked them and
   *  every later progress event ran against a dead panel. */
  const trackListenerGenRef = useRef(0)

  const cleanupTrackListeners = useCallback(() => {
    trackListenerGenRef.current += 1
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
    if (!project || !videoId || !videoPath) return
    const store = useCalibrationStore.getState()
    const isCurrentClip = () =>
      useProjectStore.getState().currentProject?.id === project.id &&
      useCalibrationStore.getState().videoId === videoId
    cleanupTrackListeners()
    const generation = trackListenerGenRef.current
    /** Keep a resolved listener only while this setup is still the current one;
     *  otherwise detach it immediately. */
    const keep = (un: () => void): boolean => {
      if (trackListenerGenRef.current !== generation) {
        un()
        return false
      }
      trackUnlistenRef.current.push(un)
      return true
    }
    setTrackProgress({ current: 0, total: 0, written: 0 })
    store.setStatus('auto-running')
    try {
      const pendingEvents: (() => void)[] = []
      interface ProgressPayload {
        jobId: string
        currentFrame: number
        totalFrames: number
        written: number
      }
      const onProgress = (e: TauriEvent<ProgressPayload>) => {
        if (trackListenerGenRef.current !== generation) return
        if (trackJobIdRef.current === null) {
          pendingEvents.push(() => onProgress(e))
          return
        }
        if (e.payload.jobId !== trackJobIdRef.current) return
        setTrackProgress({
          current: e.payload.currentFrame,
          total: e.payload.totalFrames,
          written: e.payload.written,
        })
      }
      const unProg = await listen<ProgressPayload>(
        'field-tracking-progress',
        onProgress
      )
      if (!keep(unProg)) return
      interface CompletePayload {
        jobId: string
        written: number
        meanConfidence: number
        lowConfCount: number
      }
      const onComplete = (e: TauriEvent<CompletePayload>) => {
        if (trackListenerGenRef.current !== generation) return
        if (trackJobIdRef.current === null) {
          pendingEvents.push(() => onComplete(e))
          return
        }
        if (e.payload.jobId !== trackJobIdRef.current) return
        cleanupTrackListeners()
        trackJobIdRef.current = null
        setTrackProgress(null)
        bumpCalibrationEpoch()
        const { written, meanConfidence, lowConfCount } = e.payload
        void (async () => {
          const tMs = Math.max(0, Math.round((video?.currentTime ?? 0) * 1000))
          // Overall confidence counts hand-corrected frames as 100%, so it
          // matches what the user sees being refined. Fall back to the raw mean.
          const overallRes = await commands.calibrationOverallConfidence(
            project.id,
            videoId
          )
          if (!isCurrentClip()) return
          const overall =
            overallRes.status === 'ok'
              ? (overallRes.data ?? meanConfidence)
              : meanConfidence
          const res = await commands.calibrationAtTime(project.id, videoId, tMs)
          if (!isCurrentClip()) return
          if (res.status === 'ok' && res.data) {
            store.setResolved(res.data, 'auto', 'per-frame', overall)
            if (overall >= AUTO_TRACK_CONFIDENCE) {
              // Good enough → auto-start AI tracking (the dense ROI now tracks
              // the moving camera). Decoupled from clip entry by design.
              // `force`: Auto map just recomputed the per-frame calibration, so
              // refresh any stale tracks with the new homography instead of
              // keeping the old ones (this is also how a user re-tracks a clip).
              await maybeAutoStartAiTracking({
                projectId: project.id,
                videoId,
                videoPath,
                confidence: overall,
                force: true,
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
        })().catch((err: unknown) => {
          if (!isCurrentClip()) return
          // This handler is fire-and-forget, so without a catch a throw from
          // `maybeAutoStartAiTracking` (its IPC calls all throw on error)
          // vanishes as an unhandled rejection: tracking silently never starts
          // and nothing says why. The calibration itself succeeded, so this
          // surfaces as a tracking notice rather than a calibration error.
          const message = err instanceof Error ? err.message : String(err)
          logger.warn('[telestration] auto-map tracking start failed', {
            error: message,
          })
          useTrackingStore.getState().setAITrackingNotice(message)
        })
      }
      const unDone = await listen<CompletePayload>(
        'field-tracking-complete',
        onComplete
      )
      if (!keep(unDone)) return
      interface ErrorPayload {
        jobId: string
        message: string
      }
      const onError = (e: TauriEvent<ErrorPayload>) => {
        if (trackListenerGenRef.current !== generation) return
        if (trackJobIdRef.current === null) {
          pendingEvents.push(() => onError(e))
          return
        }
        if (e.payload.jobId !== trackJobIdRef.current) return
        cleanupTrackListeners()
        trackJobIdRef.current = null
        setTrackProgress(null)
        store.setError(e.payload.message)
      }
      const unErr = await listen<ErrorPayload>('field-tracking-error', onError)
      if (!keep(unErr)) return
      const res = await commands.startFieldTracking(
        project.id,
        videoId,
        videoPath,
        // Rust's AUTO_MAP_FRAME_STEP — one definition, shared with the
        // calibration benchmark.
        null
      )
      if (trackListenerGenRef.current !== generation || !isCurrentClip()) return
      if (res.status === 'ok') {
        trackJobIdRef.current = res.data
        while (
          pendingEvents.length > 0 &&
          trackJobIdRef.current === res.data &&
          trackListenerGenRef.current === generation
        ) {
          pendingEvents.shift()?.()
        }
      } else {
        cleanupTrackListeners()
        setTrackProgress(null)
        store.setError(res.error.message)
      }
    } catch (err) {
      if (trackListenerGenRef.current !== generation || !isCurrentClip()) return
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
          <p className="text-foreground-subtle">
            {t('telestration.panel.calibration.idle')}
          </p>
        )}
        {showAlreadyTracked && (
          <p className="text-muted-foreground">
            {t('telestration.panel.calibration.cached')}
          </p>
        )}
        {status === 'auto' && !showAlreadyTracked && (
          <p className="text-muted-foreground">
            {t('telestration.panel.calibration.autoDone', {
              confidence: Math.round(confidence * 100),
              method: method || 'cv',
            })}
          </p>
        )}
        {status === 'manual' && (
          <p className="text-muted-foreground">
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

      <label className="flex cursor-pointer items-center justify-between rounded-md bg-panel/60 px-2 py-1.5 text-[11px] text-foreground hover:bg-panel-hover">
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
            className="inline-flex flex-1 items-center justify-center gap-1 rounded-md bg-panel-raised px-2 py-1.5 text-[11px] font-medium text-foreground transition hover:bg-panel-hover"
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
                ? 'bg-panel-raised text-foreground-subtle'
                : 'bg-amber-500/90 text-amber-950 hover:bg-amber-400'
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
              ? 'bg-panel-raised text-foreground-subtle'
              : 'bg-panel-raised text-foreground hover:bg-panel-hover'
          )}
        >
          {t('telestration.panel.calibration.manualMap')}
        </button>
      </div>

      {/* ── Inline 2D pitch point picker ─────────────────────────────── */}
      <div className="mt-1 space-y-1.5 rounded-md border border-border bg-panel/40 p-2">
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            {t('telestration.panel.calibration.picker')}
          </span>
          <div className="flex items-center gap-2">
            <span className="font-mono text-[10px] tabular-nums text-foreground-subtle">
              {pointCount}
            </span>
            <button
              type="button"
              onClick={() => clearWorkingPoints()}
              disabled={pointCount === 0}
              title={t('telestration.panel.calibration.clearPoints')}
              aria-label={t('telestration.panel.calibration.clearPoints')}
              className="text-foreground-subtle transition hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-foreground-subtle"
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
              className="text-foreground-subtle transition hover:text-foreground"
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
        <p className="text-[10px] leading-tight text-foreground-subtle">
          {editing
            ? armedRefId
              ? t('telestration.panel.calibration.pickerArmedHint', {
                  point: shortReferenceLabel(armedRefId),
                })
              : t('telestration.panel.calibration.pickerHint')
            : t('telestration.panel.calibration.pickerPausedHint')}
        </p>
      </div>

      {(keyframes.length > 0 || review.spans.length > 0) && (
        <div className="mt-2 space-y-1">
          <div className="text-[10px] font-medium uppercase tracking-wide text-foreground-subtle">
            {t('telestration.panel.calibration.keyframes') ??
              'Camera keyframes'}{' '}
            ({keyframes.length})
            {review.total > 0 && (
              <span className="text-amber-400/90">
                {' · '}
                {t('telestration.panel.calibration.reviewCount', {
                  count: review.total,
                })}
              </span>
            )}
          </div>
          {[
            ...keyframes.map(kf => ({ at: kf.timeMs, kf, span: null })),
            ...review.spans.map(span => ({ at: span.startMs, kf: null, span })),
          ]
            .sort((a, b) => a.at - b.at)
            .map(({ kf, span }) => {
              if (span) {
                // Not a keyframe: seek only, nothing to delete.
                return (
                  <div
                    key={`review-${span.startMs}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => seekToKeyframe(span.seekMs)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        seekToKeyframe(span.seekMs)
                      }
                    }}
                    title={t('telestration.panel.calibration.seekKeyframe')}
                    className="cursor-pointer rounded border-l-2 border-dashed border-amber-500/70 bg-amber-500/5 px-2 py-1 text-[11px] transition hover:bg-panel-hover"
                  >
                    <div className="flex items-center justify-between">
                      <span className="tabular-nums text-foreground">
                        {fmtKeyframeTime(span.startMs)}–
                        {fmtKeyframeTime(span.endMs)}
                      </span>
                      {span.kind !== 'gap' && (
                        <span className="font-mono text-[9px] tabular-nums text-amber-300">
                          {Math.round(span.worstScore * 100)}%
                        </span>
                      )}
                    </div>
                    <div className="text-[9px] leading-tight text-amber-400/90">
                      {t('telestration.panel.calibration.kfReview')}
                      {' · '}
                      {t(REVIEW_KIND_KEYS[span.kind])}
                    </div>
                  </div>
                )
              }
              if (!kf) return null
              // LiveTag-style status. Manual keyframes carry no confidence
              // (neutral). A confidence means an automatic result — today only
              // legacy single-frame Auto map rows: flagged for review when low
              // (amber), "automatic" otherwise (green).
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
                    'cursor-pointer rounded border-l-2 px-2 py-1 text-[11px] transition hover:bg-panel-hover',
                    lowConf
                      ? 'border-amber-500/70 bg-amber-500/5'
                      : isAuto
                        ? 'border-emerald-500/60 bg-panel'
                        : 'border-divider-strong bg-panel'
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="tabular-nums text-foreground">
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
                        className="text-foreground-subtle transition hover:text-red-400"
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
                          : 'text-foreground-subtle'
                    )}
                  >
                    {label}
                  </div>
                </div>
              )
            })}
          {review.total > review.spans.length && (
            <p className="text-[10px] leading-tight text-amber-400/90">
              {t('telestration.panel.calibration.reviewMore', {
                count: review.total - review.spans.length,
              })}
            </p>
          )}
          <p className="text-[10px] leading-tight text-foreground-subtle">
            {t('telestration.panel.calibration.keyframesHint')}
          </p>
        </div>
      )}
    </div>
  )
}
