import { forwardRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Check,
  Crosshair,
  Loader2,
  Sparkles,
  Timer,
  Trash2,
} from 'lucide-react'

import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import type { EnterAnimationKind, EnterSpec, VfxEffect } from '../types'
import type { VideoOverlayDimensions } from './VideoOverlay'
import { effectToolbarPosition } from '../lib/effectToolbarGeometry'
import {
  isChainEffect,
  isDynamicEffect,
  isTrackableEffect,
} from '../lib/effectClassify'
import { isTimerRunning } from '../lib/timerTime'
import {
  MAX_HOLD_DURATION_MS,
  MIN_HOLD_DURATION_MS,
} from '../lib/presentationTime'
import {
  defaultEnterFor,
  enterExceedsHold,
  MAX_ENTER_DELAY_MS,
  MAX_ENTER_DURATION_MS,
} from '../lib/enterAnimation'

interface EffectActionToolbarProps {
  effect: VfxEffect
  dims: VideoOverlayDimensions
  /** Measured text bounds (px) for a text effect — required to place the bar
   *  over a text mark, whose size isn't known from geometry alone. */
  textBbox?: { x: number; y: number; w: number; h: number }
  onConfirm: () => void
  onTrack: () => void
  /** AI tracking is being prepared for a follow-player pick. */
  trackPending?: boolean
  onDelete: () => void
  /** Present when the effect is a static freeze drawing whose display duration
   *  (its freeze hold's length) can be edited from the bar. */
  durationMs?: number
  onSetDuration?: (ms: number) => void
  /** Entrance schedule of the selected effect; absent = none declared yet. */
  enter?: EnterSpec
  onSetEnter?: (enter: EnterSpec) => void
  /** Length of the freeze this effect sits on, for the over-run warning. */
  holdDurationMs?: number
  /** Restart the effect's entrance so the analyst can watch it while paused. */
  onReplayEnter?: () => void
  onBeginGesture?: () => void
  onCommitGesture?: () => void
  onCancelGesture?: () => void
}

/**
 * Floating action bar shown above a selected effect (Metrica-style): confirm
 * (deselect), track (anchor to a player, or start/pause a Timer),
 * display-duration (static freeze drawings only) and delete. Positioned in
 * canvas CSS pixels; it renders inside the VideoOverlay wrapper, whose top-left
 * coincides with the canvas, so `effectBoundsPx` coordinates map straight to
 * `left`/`top`.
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
    durationMs,
    onSetDuration,
    enter,
    onSetEnter,
    holdDurationMs,
    onReplayEnter,
    onBeginGesture,
    onCommitGesture,
    onCancelGesture,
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
  const showDuration = durationMs != null && onSetDuration != null
  const showEntrance = onSetEnter != null

  return (
    <div
      ref={ref}
      className="pointer-events-auto absolute z-30 flex -translate-x-1/2 items-center gap-0.5 rounded-md border border-white/15 bg-media-overlay p-0.5 text-media-overlay-foreground shadow-lg backdrop-blur-sm"
      style={{ left: `${position.left}px`, top: `${position.top}px` }}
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
      {showDuration && (
        <DurationControl
          durationMs={durationMs}
          onSetDuration={onSetDuration}
          onBeginGesture={onBeginGesture}
          onCommitGesture={onCommitGesture}
          onCancelGesture={onCancelGesture}
          title={t('telestration.vfx.duration')}
          label={t('telestration.vfx.holdDuration')}
        />
      )}
      {showEntrance && (
        <EntranceControl
          effectKind={effect.kind}
          enter={enter}
          onSetEnter={onSetEnter}
          holdDurationMs={holdDurationMs}
          onReplayEnter={onReplayEnter}
          onBeginGesture={onBeginGesture}
          onCommitGesture={onCommitGesture}
          onCancelGesture={onCancelGesture}
        />
      )}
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

/** Clock button + popover to set the static effect's display duration (seconds).
 *  Mirrors the freeze-hold editor that previously lived on the timeline. */
function DurationControl({
  durationMs,
  onSetDuration,
  title,
  label,
  onBeginGesture,
  onCommitGesture,
  onCancelGesture,
}: {
  durationMs: number
  onSetDuration: (ms: number) => void
  title: string
  label: string
  onBeginGesture?: () => void
  onCommitGesture?: () => void
  onCancelGesture?: () => void
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={title}
          aria-label={title}
          className="inline-flex h-7 w-7 items-center justify-center rounded text-media-overlay-foreground transition-colors hover:bg-white/10"
        >
          <Timer className="h-4 w-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="w-44 border-border bg-panel text-foreground"
      >
        <div className="space-y-1.5">
          <Label className="text-[11px] text-foreground-subtle">{label}</Label>
          <SecondsInput
            valueMs={durationMs}
            minMs={MIN_HOLD_DURATION_MS}
            maxMs={MAX_HOLD_DURATION_MS}
            step={0.5}
            onChangeMs={onSetDuration}
            onBeginGesture={onBeginGesture}
            onCommitGesture={onCommitGesture}
            onCancelGesture={onCancelGesture}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}

/**
 * Sparkle button + popover for the effect's entrance animation.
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
function EntranceControl({
  effectKind,
  enter,
  onSetEnter,
  holdDurationMs,
  onReplayEnter,
  onBeginGesture,
  onCommitGesture,
  onCancelGesture,
}: {
  effectKind: VfxEffect['kind']
  enter?: EnterSpec
  onSetEnter: (enter: EnterSpec) => void
  holdDurationMs?: number
  onReplayEnter?: () => void
  onBeginGesture?: () => void
  onCommitGesture?: () => void
  onCancelGesture?: () => void
}) {
  const { t } = useTranslation()
  const current = enter ?? defaultEnterFor(effectKind, 0)
  const exceedsHold =
    holdDurationMs != null && enterExceedsHold(current, holdDurationMs)
  const kinds: readonly EnterAnimationKind[] = ['auto', 'fade', 'none']
  const title = t('telestration.vfx.enter')

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={title}
          aria-label={title}
          className={cn(
            'inline-flex h-7 w-7 items-center justify-center rounded transition-colors hover:bg-white/10',
            enter && enter.kind !== 'none'
              ? 'text-sky-300'
              : 'text-media-overlay-foreground'
          )}
        >
          <Sparkles className="h-4 w-4" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        className="w-56 border-border bg-panel text-foreground"
      >
        <div className="space-y-2.5">
          <div className="space-y-1.5">
            <Label className="text-[11px] text-foreground-subtle">
              {t('telestration.vfx.enterKind')}
            </Label>
            <div className="flex gap-1">
              {kinds.map(kind => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => onSetEnter({ ...current, kind })}
                  className={cn(
                    'h-7 flex-1 rounded border text-[11px] transition-colors',
                    current.kind === kind
                      ? 'border-sky-400 bg-sky-500/15 text-foreground'
                      : 'border-divider-strong bg-panel-raised text-foreground-subtle hover:bg-white/5'
                  )}
                >
                  {t(
                    `telestration.vfx.enterKind${kind === 'auto' ? 'Auto' : kind === 'fade' ? 'Fade' : 'None'}`
                  )}
                </button>
              ))}
            </div>
          </div>
          <EntranceSeconds
            label={t('telestration.vfx.enterDuration')}
            value={current.durationMs}
            min={0.1}
            max={MAX_ENTER_DURATION_MS / 1000}
            disabled={current.kind === 'none'}
            onChange={durationMs => onSetEnter({ ...current, durationMs })}
            onBeginGesture={onBeginGesture}
            onCommitGesture={onCommitGesture}
            onCancelGesture={onCancelGesture}
          />
          <EntranceSeconds
            label={t('telestration.vfx.enterDelay')}
            value={current.delayMs}
            min={0}
            max={MAX_ENTER_DELAY_MS / 1000}
            disabled={current.kind === 'none'}
            onChange={delayMs => onSetEnter({ ...current, delayMs })}
            onBeginGesture={onBeginGesture}
            onCommitGesture={onCommitGesture}
            onCancelGesture={onCancelGesture}
          />
          {exceedsHold && (
            <p className="text-[11px] leading-snug text-amber-400">
              {t('telestration.vfx.enterExceedsHold')}
            </p>
          )}
          {onReplayEnter && (
            <button
              type="button"
              onClick={onReplayEnter}
              className="h-7 w-full rounded border border-divider-strong bg-panel-raised text-[11px] text-foreground-subtle transition-colors hover:bg-white/5"
            >
              {t('telestration.vfx.enterReplay')}
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function EntranceSeconds({
  label,
  value,
  min,
  max,
  disabled,
  onChange,
  onBeginGesture,
  onCommitGesture,
  onCancelGesture,
}: {
  label: string
  value: number
  min: number
  max: number
  disabled: boolean
  onChange: (ms: number) => void
  onBeginGesture?: () => void
  onCommitGesture?: () => void
  onCancelGesture?: () => void
}) {
  return (
    <div className="space-y-1.5">
      <Label className="text-[11px] text-foreground-subtle">{label}</Label>
      <SecondsInput
        valueMs={value}
        minMs={min * 1000}
        maxMs={max * 1000}
        step={0.1}
        disabled={disabled}
        onChangeMs={onChange}
        onBeginGesture={onBeginGesture}
        onCommitGesture={onCommitGesture}
        onCancelGesture={onCancelGesture}
      />
    </div>
  )
}

/**
 * A seconds field over a millisecond value, bounded to [minMs, maxMs].
 *
 * The field keeps the text being typed while it has focus. Bound straight to
 * the stored number, a keystroke that did not parse to an accepted value —
 * the `0` of `0.5` — was reverted on the next render, so `0.5` could not be
 * typed at all. Each accepted value is applied as typed, clamped; focus and
 * blur bracket the edit as one undo step, and Escape cancels it.
 */
function SecondsInput({
  valueMs,
  minMs,
  maxMs,
  step,
  disabled = false,
  onChangeMs,
  onBeginGesture,
  onCommitGesture,
  onCancelGesture,
}: {
  valueMs: number
  minMs: number
  maxMs: number
  step: number
  disabled?: boolean
  onChangeMs: (ms: number) => void
  onBeginGesture?: () => void
  onCommitGesture?: () => void
  onCancelGesture?: () => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  return (
    <Input
      type="number"
      min={minMs / 1000}
      max={maxMs / 1000}
      step={step}
      disabled={disabled}
      value={draft ?? String(Math.round(valueMs) / 1000)}
      onFocus={event => {
        setDraft(event.currentTarget.value)
        onBeginGesture?.()
      }}
      onBlur={() => {
        setDraft(null)
        onCommitGesture?.()
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          onCancelGesture?.()
          event.currentTarget.blur()
        } else if (event.key === 'Enter') {
          event.currentTarget.blur()
        }
      }}
      onChange={event => {
        setDraft(event.target.value)
        const seconds = Number.parseFloat(event.target.value)
        if (!Number.isFinite(seconds) || seconds <= 0) return
        onChangeMs(Math.round(Math.min(Math.max(seconds * 1000, minMs), maxMs)))
      }}
      className="h-8 border-divider-strong bg-panel-raised text-sm"
    />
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
  children: React.ReactNode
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
