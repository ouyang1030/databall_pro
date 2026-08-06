import { forwardRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Crosshair, Loader2, Timer, Trash2 } from 'lucide-react'

import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import type { VfxEffect } from '../types'
import type { VideoOverlayDimensions } from './VideoOverlay'
import { effectToolbarPosition } from '../lib/effectToolbarGeometry'
import {
  isChainEffect,
  isDynamicEffect,
  isTrackableEffect,
} from '../lib/effectClassify'
import { isTimerRunning } from '../lib/timerTime'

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
          <Input
            type="number"
            min={0.5}
            step={0.5}
            value={durationMs / 1000}
            onFocus={onBeginGesture}
            onBlur={onCommitGesture}
            onKeyDown={event => {
              if (event.key === 'Escape') {
                onCancelGesture?.()
                event.currentTarget.blur()
              }
            }}
            onChange={e => {
              const v = Number.parseFloat(e.target.value)
              if (Number.isFinite(v) && v > 0) onSetDuration(v * 1000)
            }}
            className="h-8 border-divider-strong bg-panel-raised text-sm"
          />
        </div>
      </PopoverContent>
    </Popover>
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
