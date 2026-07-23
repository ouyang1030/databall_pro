import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowUpRight,
  ChevronRight,
  CircleDashed,
  Flashlight,
  Eraser,
  Loader2,
  Maximize2,
  Minimize2,
  Pencil,
  Sparkles,
  Square,
  Target,
  Timer,
  Wand2,
  X,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import { listen } from '@tauri-apps/api/event'
import { commands } from '@/lib/bindings'
import type { CalibrationKeyframe } from '@/lib/bindings'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Label } from '@/components/ui/label'
import { ArrowLookControls } from '@/features/vfx/components/ArrowLookControls'
import { DistanceDisplayControl } from '@/features/vfx/components/DistanceDisplayControl'
import { ShineControls } from '@/features/vfx/components/ShineControls'
import { DribbleArrowIcon } from '@/features/vfx/components/DribbleArrowIcon'
import { LobArrowIcon } from '@/features/vfx/components/LobArrowIcon'
import {
  ARROW_WIDTH_PRESETS,
  nearestWidthKey,
} from '@/features/vfx/lib/arrowStyle'
import { useVfxVideo } from '@/features/vfx/context/VfxVideoContext'
import { maybeAutoStartAiTracking } from '@/features/telestration/hooks/useAutoTrackingPipeline'
import { cn } from '@/lib/utils'
import { useVfxStore } from '@/features/vfx/store/vfxStore'
import { useVfxToolStore } from '@/features/vfx/store/vfxToolStore'
import { TOOLS } from '@/features/vfx/tools'
import type { VfxEffect, VfxToolKind } from '@/features/vfx/types'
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
 *   │ Basic / Common / …           │  ← stacked preset sections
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
/** Auto-map calibrates every Nth frame; the DB interpolates calibration
 *  between the results and the per-frame One-Euro filter smooths them, so a
 *  moving broadcast camera tracks cleanly at a stride of 3 — ~3× faster than
 *  calibrating every frame, with no visible lag on normal pans. */
const AUTO_MAP_FRAME_STEP = 3

const CATEGORIES: readonly PresetCategory[] = ['basic', 'common', 'tactics']

/**
 * Halo and Spotlight are two looks of the one player-follow `spotlight` effect
 * (ring vs ring+beam): both place a highlight that can sit statically or ride a
 * clicked player's track, with the same confirm / track / duration / delete bar
 * as the magnifier. They share the `spotlight` tool and seed its `variant`, so
 * they live here rather than being auto-derived once from TOOLS.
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
 * Free Form and Timer get matching property-popover tiles with controls suited
 * to their own appearance.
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
  'carpetRect',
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
    <div className="border-b border-zinc-800 px-1.5 pt-1.5 pb-2">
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
                <BasicToolSettingsTile tool="freeForm" />
              </li>
            </>
          ) : cat === 'tactics' ? (
            <TacticsTiles />
          ) : null
        if (items.length === 0 && !leading) return null
        return (
          <section key={cat} className="mb-2.5 last:mb-0">
            <h3 className="mb-1 px-0.5 text-[10px] font-semibold uppercase tracking-wider text-zinc-400">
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
          {preset.id === 'linkedRings' || preset.id === 'manMark' ? (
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
}: {
  color: string
  onColor: (color: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-zinc-400">
        {t('telestration.vfx.color')}
      </Label>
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
                ? 'scale-110 border-zinc-100'
                : 'border-zinc-700 hover:border-zinc-500'
            )}
            style={{ backgroundColor: hex }}
          />
        ))}
      </div>
    </div>
  )
}

type BasicConfigurableTool = 'freeForm' | 'timer'

const BASIC_TOOL_META: Record<
  BasicConfigurableTool,
  { icon: LucideIcon; i18nKey: string }
> = {
  freeForm: { icon: Pencil, i18nKey: 'telestration.vfx.freeForm' },
  timer: { icon: Timer, i18nKey: 'telestration.vfx.timer' },
}

const TIMER_FONT_SIZE_PRESETS = [20, 28, 36] as const

/**
 * Free Form and Timer mirror the arrow tile interaction: clicking arms the
 * tool and opens a small property popover. Each tool owns remembered defaults
 * so changing a freehand stroke never changes arrow styling, and changing a
 * Timer never changes ordinary text.
 */
function BasicToolSettingsTile({ tool }: { tool: BasicConfigurableTool }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const color = useVfxStore(s =>
    tool === 'freeForm' ? s.defaults.freeForm.color : s.defaults.timer.color
  )
  const size = useVfxStore(s =>
    tool === 'freeForm' ? s.defaults.freeForm.width : s.defaults.timer.fontSize
  )
  const { icon: Icon, i18nKey } = BASIC_TOOL_META[tool]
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
              : 'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100'
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4 transition-colors',
              active
                ? 'text-sky-300'
                : 'text-zinc-400 group-hover:text-zinc-200'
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
        className="w-60 border-zinc-800 bg-zinc-900 text-zinc-100"
      >
        <div className="space-y-3">
          <ColorPresetRow
            color={color}
            onColor={value => {
              const store = useVfxStore.getState()
              if (tool === 'freeForm') {
                store.setFreeFormDefault({ color: value })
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
            <TimerFontSizeRow
              fontSize={size}
              onFontSize={fontSize =>
                useVfxStore.getState().setTimerDefault({ fontSize })
              }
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
      <Label className="text-xs text-zinc-400">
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
                : 'border-zinc-700 text-zinc-400 hover:border-zinc-500 hover:text-zinc-200'
            )}
          >
            {t(preset.i18nKey)}
          </button>
        ))}
      </div>
    </div>
  )
}

function TimerFontSizeRow({
  fontSize,
  onFontSize,
}: {
  fontSize: number
  onFontSize: (fontSize: number) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-zinc-400">
        {t('telestration.vfx.textSize')}
      </Label>
      <div className="grid grid-cols-3 gap-1">
        {TIMER_FONT_SIZE_PRESETS.map(value => (
          <button
            key={value}
            type="button"
            onClick={() => onFontSize(value)}
            aria-pressed={fontSize === value}
            aria-label={`${value}px`}
            className={cn(
              'flex h-8 items-center justify-center rounded border text-[11px] transition-colors',
              fontSize === value
                ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                : 'border-zinc-700 text-zinc-400 hover:border-zinc-500 hover:text-zinc-200'
            )}
          >
            {value}
          </button>
        ))}
      </div>
    </div>
  )
}

// ─── Tactics tool tiles (shape / relationship / annotation tools) ─────────

/** Shape tools in Tactics that render a settings popover. */
type ShapeTileKind =
  | 'terrainLine'
  | 'carpetRect'
  | 'zone'
  | 'formationArea'
  | 'visionCone'

type TacticsTileKind =
  | ShapeTileKind
  | 'manMark'
  | 'movePlayer'
  | 'text'
  | 'timer'

/** Stable product order for the merged Shapes + Analysis category. */
const TACTICS_TILE_KINDS: readonly TacticsTileKind[] = [
  'carpetRect',
  'zone',
  'formationArea',
  'manMark',
  'movePlayer',
  'visionCone',
  'terrainLine',
  'text',
  'timer',
]

function plainTacticsPreset(kind: 'movePlayer' | 'text'): Preset {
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
          case 'carpetRect':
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
          case 'text':
            tile = <PresetTile preset={plainTacticsPreset(kind)} />
            break
          case 'timer':
            tile = <BasicToolSettingsTile tool="timer" />
            break
        }
        return <li key={kind}>{tile}</li>
      })}
    </>
  )
}

/** Fill-opacity presets offered by the area shapes (zone / rect / formation). */
const FILL_OPACITY_PRESETS = [0.15, 0.25, 0.4] as const

/** The preset closest to `value` — mirrors `nearestWidthKey` so a legacy /
 *  non-preset opacity still highlights its nearest button (one always active),
 *  rather than the exact-match `FillOpacityRow` leaving all buttons unlit. */
function nearestFillPreset(value: number): number {
  let best: number = FILL_OPACITY_PRESETS[0]
  for (const preset of FILL_OPACITY_PRESETS) {
    if (Math.abs(preset - value) < Math.abs(best - value)) best = preset
  }
  return best
}

function FillOpacityRow({
  value,
  onChange,
}: {
  value: number
  onChange: (alpha: number) => void
}) {
  const { t } = useTranslation()
  const nearest = nearestFillPreset(value)
  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-zinc-400">
        {t('telestration.vfx.fillOpacity')}
      </Label>
      <div className="grid grid-cols-3 gap-1">
        {FILL_OPACITY_PRESETS.map(preset => {
          const active = preset === nearest
          return (
            <button
              key={preset}
              type="button"
              onClick={() => onChange(preset)}
              aria-pressed={active}
              aria-label={`${Math.round(preset * 100)}%`}
              className={cn(
                'flex h-8 items-center justify-center rounded border text-[11px] transition-colors',
                active
                  ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                  : 'border-zinc-700 text-zinc-400 hover:border-zinc-500 hover:text-zinc-200'
              )}
            >
              {Math.round(preset * 100)}%
            </button>
          )
        })}
      </div>
    </div>
  )
}

/**
 * A shape-oriented Tactics tile (terrain line / pitch rectangle / zone /
 * formation area / vision cone). Like the arrow tiles it arms the tool and
 * drops a property popover — a colour row plus the control suited to the shape:
 * stroke width for the terrain line, fill opacity for the area shapes,
 * colour-only for the vision cone. Each shape owns its colour (and its
 * fill/width) in its own defaults bag, so tuning one shape never disturbs
 * another — matching how each drawer reads its per-kind bag.
 */
function ShapeToolSettingsTile({ kind }: { kind: ShapeTileKind }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const terrain = useVfxStore(s => s.defaults.terrainLine)
  const carpet = useVfxStore(s => s.defaults.carpetRect)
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
      : kind === 'carpetRect'
        ? carpet.color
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
      case 'carpetRect':
        store.setCarpetRectDefault({ color: value })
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
              : 'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100'
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4 transition-colors',
              active
                ? 'text-sky-300'
                : 'text-zinc-400 group-hover:text-zinc-200'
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
        className="w-60 border-zinc-800 bg-zinc-900 text-zinc-100"
      >
        <div className="space-y-3">
          <ColorPresetRow color={color} onColor={setColor} />
          {kind === 'terrainLine' && (
            <StrokeWidthPresetRow
              width={terrain.width}
              onWidth={width =>
                useVfxStore.getState().setTerrainLineDefault({ width })
              }
            />
          )}
          {kind === 'zone' && (
            <FillOpacityRow
              value={zone.fillAlpha}
              onChange={fillAlpha =>
                useVfxStore.getState().setZoneDefault({ fillAlpha })
              }
            />
          )}
          {kind === 'carpetRect' && (
            <FillOpacityRow
              value={carpet.fillAlpha}
              onChange={fillAlpha =>
                useVfxStore.getState().setCarpetRectDefault({ fillAlpha })
              }
            />
          )}
          {kind === 'formationArea' && (
            <FillOpacityRow
              value={formation.fillAlpha}
              onChange={fillAlpha =>
                useVfxStore.getState().setFormationDefault({ fillAlpha })
              }
            />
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
              : 'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100'
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4 transition-colors',
              active
                ? 'text-sky-300'
                : 'text-zinc-400 group-hover:text-zinc-200'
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
        className="w-60 border-zinc-800 bg-zinc-900 text-zinc-100"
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

/** Linked Rings and Man Marking gain a compact property popover whose final
 * row mirrors the Basic Arrow distance control. */
function RelationshipSettingsTile({ kind }: { kind: RelationshipToolKind }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const selectedTool = useVfxStore(s => s.selectedTool)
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
              : 'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-900 hover:text-zinc-100'
          )}
        >
          <Icon
            className={cn(
              'h-4 w-4 transition-colors',
              active
                ? 'text-sky-300'
                : 'text-zinc-400 group-hover:text-zinc-200'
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
        className="w-60 border-zinc-800 bg-zinc-900 text-zinc-100"
      >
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
  const videoId = useCalibrationStore(s => s.videoId)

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
              // `force`: Auto map just recomputed the per-frame calibration, so
              // refresh any stale tracks with the new homography instead of
              // keeping the old ones (this is also how a user re-tracks a clip).
              const videoPath = `${project.projectDir}/clips/${videoId}`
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
        AUTO_MAP_FRAME_STEP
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
