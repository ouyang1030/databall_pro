import { forwardRef, useRef, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Check,
  Crosshair,
  Loader2,
  SlidersHorizontal,
  Sparkles,
  Timer,
  Trash2,
  type LucideIcon,
} from 'lucide-react'

import { cn } from '@/lib/utils'
import { useVfxStore } from '@/shared/stores/vfxStore'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import type { EnterAnimationKind, EnterSpec } from '../types'
import type { VideoOverlayDimensions } from './VideoOverlay'
import { effectToolbarPosition } from '../lib/effectToolbarGeometry'
import {
  isChainEffect,
  isDynamicEffect,
  isTrackableEffect,
} from '../lib/effectClassify'
import { isTimerRunning } from '../lib/timerTime'
import {
  defaultEnterFor,
  enterExceedsHold,
  MAX_ENTER_DELAY_MS,
  MAX_ENTER_DURATION_MS,
} from '../lib/enterAnimation'
import {
  EffectProperties,
  type EffectPropertiesProps,
} from './EffectProperties'
import { EffectTime, type EffectTimeProps } from './EffectTime'
import { SecondsField } from './SecondsField'

interface EffectActionToolbarProps
  extends EffectPropertiesProps, EffectTimeProps {
  dims: VideoOverlayDimensions
  /** Measured text bounds (px) for a text effect — required to place the bar
   *  over a text mark, whose size isn't known from geometry alone. */
  textBbox?: { x: number; y: number; w: number; h: number }
  onConfirm: () => void
  onTrack: () => void
  /** AI tracking is being prepared for a follow-player pick. */
  trackPending?: boolean
  onDelete: () => void
  onSetEnter: (enter: EnterSpec) => void
  /** Restart the effect's entrance so the analyst can watch it while paused. */
  onReplayEnter: () => void
}

/**
 * Floating action bar shown above a selected effect (Metrica-style): confirm
 * (deselect), track (anchor to a player, or start/pause a Timer), how it looks,
 * when it shows, how it enters, and delete. Positioned in canvas CSS pixels; it
 * renders inside the VideoOverlay wrapper, whose top-left coincides with the
 * canvas, so `effectBoundsPx` coordinates map straight to `left`/`top`.
 *
 * The panel updates this element from the exact geometry resolved for each
 * presented video frame, so dynamic effects keep the bar over the players.
 */
export const EffectActionToolbar = forwardRef<
  HTMLDivElement,
  EffectActionToolbarProps
>(function EffectActionToolbar(
  {
    effect,
    dims,
    textBbox,
    onConfirm,
    onTrack,
    trackPending = false,
    onDelete,
    onLockToGround,
    frameMs,
    onScope,
    onSetEnter,
    onReplayEnter,
  },
  ref
) {
  const { t } = useTranslation()
  if (dims.width === 0 || dims.height === 0) return null

  const position = effectToolbarPosition(effect, dims, textBbox)

  // Node chains (linked rings / formation area) get the same follow toggle as
  // the single-anchor effects — it pins every node at once instead of binding
  // one anchor, so they route around `isTrackableEffect`.
  const trackable =
    effect.kind === 'timer' ||
    effect.kind === 'manMark' ||
    isTrackableEffect(effect) ||
    isChainEffect(effect)
  const tracking =
    effect.kind === 'timer' ? isTimerRunning(effect) : isDynamicEffect(effect)

  return (
    <div
      ref={ref}
      className="pointer-events-auto absolute z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-md border border-white/15 bg-media-overlay p-0.5 text-media-overlay-foreground shadow-lg backdrop-blur-sm"
      style={{ left: position?.left, top: position?.top }}
      // Keep clicks on the bar from reaching the canvas (which would hit-test /
      // deselect the effect the bar acts on).
      onPointerDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
    >
      <ToolbarButton
        title={t('telestration.vfx.confirm')}
        onClick={onConfirm}
        className="text-emerald-400 hover:bg-emerald-500/15 hover:text-emerald-300"
      >
        <Check className="h-4 w-4" />
      </ToolbarButton>
      {trackable && (
        <ToolbarButton
          title={t(
            trackPending
              ? 'telestration.vfx.trackPreparing'
              : effect.kind === 'timer'
                ? tracking
                  ? 'telestration.vfx.timerPause'
                  : 'telestration.vfx.timerStart'
                : 'telestration.vfx.track'
          )}
          onClick={onTrack}
          disabled={trackPending}
          className={cn(
            tracking
              ? 'text-sky-300 hover:bg-sky-500/20'
              : 'text-media-overlay-foreground hover:bg-white/10'
          )}
        >
          {trackPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Crosshair className="h-4 w-4" />
          )}
        </ToolbarButton>
      )}
      <SettingsButton
        title={t('telestration.vfx.properties')}
        icon={SlidersHorizontal}
      >
        <EffectProperties effect={effect} onLockToGround={onLockToGround} />
      </SettingsButton>
      <SettingsButton title={t('telestration.vfx.duration')} icon={Timer}>
        <EffectTime effect={effect} frameMs={frameMs} onScope={onScope} />
      </SettingsButton>
      <SettingsButton
        title={t('telestration.vfx.enter')}
        icon={Sparkles}
        active={effect.enter !== undefined && effect.enter.kind !== 'none'}
      >
        <Entrance
          effect={effect}
          onSetEnter={onSetEnter}
          onReplayEnter={onReplayEnter}
        />
      </SettingsButton>
      <ToolbarButton
        title={t('telestration.vfx.delete')}
        onClick={onDelete}
        className="text-red-400 hover:bg-red-500/15 hover:text-red-300"
      >
        <Trash2 className="h-4 w-4" />
      </ToolbarButton>
    </div>
  )
})

/** A button of the bar that opens settings: beside the bar, because the drawing
 *  they change is below it, and staying there when the bar moves with the drawing. */
function SettingsButton({
  title,
  icon: Icon,
  active = false,
  children,
}: {
  title: string
  icon: LucideIcon
  active?: boolean
  children: ReactNode
}) {
  const anchorRef = useRef({ getBoundingClientRect: () => new DOMRect() })
  return (
    <Popover>
      <PopoverAnchor virtualRef={anchorRef} />
      <PopoverTrigger asChild>
        <button
          type="button"
          title={title}
          aria-label={title}
          onClick={event => {
            const bar = event.currentTarget.parentElement
            const box = bar?.getBoundingClientRect() ?? new DOMRect()
            anchorRef.current = { getBoundingClientRect: () => box }
          }}
          className={cn(
            'inline-flex h-7 w-7 items-center justify-center rounded transition-colors hover:bg-white/10',
            active ? 'text-sky-300' : 'text-media-overlay-foreground'
          )}
        >
          <Icon className="h-4 w-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="end"
        collisionPadding={8}
        className="max-h-(--radix-popover-content-available-height) w-60 overflow-y-auto border-border bg-panel text-foreground"
      >
        <div className="space-y-3">{children}</div>
      </PopoverContent>
    </Popover>
  )
}

const ENTER_KINDS: readonly { kind: EnterAnimationKind; i18nKey: string }[] = [
  { kind: 'auto', i18nKey: 'telestration.vfx.enterKindAuto' },
  { kind: 'fade', i18nKey: 'telestration.vfx.enterKindFade' },
  { kind: 'none', i18nKey: 'telestration.vfx.enterKindNone' },
]

/**
 * The effect's entrance animation.
 *
 * Delay is the control that matters: it is what turns several drawings on one
 * frozen frame into a sequence instead of a simultaneous pop. Drawings
 * committed onto a freeze already arrive pre-staggered, so this is where an
 * analyst re-times or disables that.
 *
 * An effect with no declared entrance shows `auto` at its built-in duration —
 * the closest description of what preview already does. Nothing is written
 * until a control is actually used, so simply opening the popover never
 * changes how an existing effect exports.
 */
function Entrance({
  effect,
  onSetEnter,
  onReplayEnter,
}: Pick<EffectActionToolbarProps, 'effect' | 'onSetEnter' | 'onReplayEnter'>) {
  const { t } = useTranslation()
  const hold = useVfxStore(s => s.holds.find(h => h.id === effect.holdId))
  const current = effect.enter ?? defaultEnterFor(effect.kind, 0)
  const exceedsHold =
    hold !== undefined && enterExceedsHold(current, hold.holdDurationMs)

  return (
    <>
      <div className="space-y-1.5">
        <Label className="text-xs text-muted-foreground">
          {t('telestration.vfx.enterKind')}
        </Label>
        <div className="flex gap-1">
          {ENTER_KINDS.map(({ kind, i18nKey }) => (
            <button
              key={kind}
              type="button"
              onClick={() => onSetEnter({ ...current, kind })}
              aria-pressed={current.kind === kind}
              className={cn(
                'h-8 flex-1 rounded border text-[11px] transition-colors',
                current.kind === kind
                  ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                  : 'border-divider-strong text-muted-foreground hover:text-foreground'
              )}
            >
              {t(i18nKey)}
            </button>
          ))}
        </div>
      </div>
      <SecondsField
        label={t('telestration.vfx.enterDuration')}
        valueMs={current.durationMs}
        minMs={100}
        maxMs={MAX_ENTER_DURATION_MS}
        step={0.1}
        disabled={current.kind === 'none'}
        onChange={durationMs => onSetEnter({ ...current, durationMs })}
      />
      <SecondsField
        label={t('telestration.vfx.enterDelay')}
        valueMs={current.delayMs}
        maxMs={MAX_ENTER_DELAY_MS}
        step={0.1}
        disabled={current.kind === 'none'}
        onChange={delayMs => onSetEnter({ ...current, delayMs })}
      />
      {exceedsHold && (
        <p className="text-[11px] leading-snug text-amber-400">
          {t('telestration.vfx.enterExceedsHold')}
        </p>
      )}
      <button
        type="button"
        onClick={onReplayEnter}
        className="h-8 w-full rounded border border-divider-strong text-[11px] text-muted-foreground transition-colors hover:text-foreground"
      >
        {t('telestration.vfx.enterReplay')}
      </button>
    </>
  )
}

function ToolbarButton({
  title,
  onClick,
  className,
  disabled = false,
  children,
}: {
  title: string
  onClick: () => void
  className?: string
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'inline-flex h-7 w-7 items-center justify-center rounded transition-colors',
        disabled && 'cursor-not-allowed opacity-60',
        className
      )}
    >
      {children}
    </button>
  )
}
