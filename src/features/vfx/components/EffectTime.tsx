import { useTranslation } from 'react-i18next'

import { cn } from '@/lib/utils'
import { useVfxStore, type FreezeScope } from '@/shared/stores/vfxStore'
import { useVfxVideo } from '../context/VfxVideoContext'
import { useVideoDurationMs } from '../hooks/useVideoDurationMs'
import { canFreeze } from '../lib/effectClassify'
import {
  MAX_HOLD_DURATION_MS,
  MIN_HOLD_DURATION_MS,
} from '../lib/presentationTime'
import type { VfxEffect } from '../types'
import { SecondsField } from './SecondsField'

const FREEZE_SCOPES: readonly { scope: FreezeScope; i18nKey: string }[] = [
  { scope: 'hold', i18nKey: 'telestration.vfx.holdScopeHoldOnly' },
  { scope: 'holdAndAfter', i18nKey: 'telestration.vfx.holdScopeHoldPlus' },
  { scope: 'clip', i18nKey: 'telestration.vfx.holdScopeWholeClip' },
]

/** Shortest time a drawing can be asked to stay after its freeze. */
const MIN_AFTER_HOLD_MS = 100

export interface EffectTimeProps {
  effect: VfxEffect
  /** Source time of the frame on screen. */
  frameMs: () => number | undefined
  /** Attach the drawing to a freeze or take it off. */
  onScope: (scope: FreezeScope) => void
}

/**
 * When a drawing shows. A still one belongs to its freeze, stays for some time
 * after it, or shows as long as the clip runs; one without a freeze can also be
 * given a time of its own.
 */
export function EffectTime({ effect, frameMs, onScope }: EffectTimeProps) {
  const { t } = useTranslation()
  const hold = useVfxStore(s => s.holds.find(h => h.id === effect.holdId))
  const clipMs = useVideoDurationMs(useVfxVideo()) ?? undefined

  const { startMs, endMs } = effect
  const timed = startMs !== undefined || endMs !== undefined
  const scope = hold ? (timed ? 'holdAndAfter' : 'hold') : timed ? null : 'clip'

  const set = (time: Pick<VfxEffect, 'startMs' | 'endMs'>) =>
    useVfxStore.getState().updateEffect(effect.id, time)
  // An end at the end of the clip is none, and neither is a start at 0.
  const setStart = (ms: number) => set({ startMs: ms > 0 ? ms : undefined })
  const setEnd = (ms: number) =>
    set({ endMs: clipMs !== undefined && ms >= clipMs ? undefined : ms })

  return (
    <>
      {canFreeze(effect) && (
        <div className="space-y-1">
          {FREEZE_SCOPES.map(option => (
            <button
              key={option.scope}
              type="button"
              onClick={() => onScope(option.scope)}
              aria-pressed={scope === option.scope}
              className={cn(
                'min-h-8 w-full rounded border px-2.5 py-1 text-start text-xs transition-colors',
                scope === option.scope
                  ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                  : 'border-divider-strong text-muted-foreground hover:text-foreground'
              )}
            >
              {t(option.i18nKey)}
            </button>
          ))}
        </div>
      )}
      {hold && (
        <SecondsField
          label={t('telestration.vfx.holdDuration')}
          valueMs={hold.holdDurationMs}
          minMs={MIN_HOLD_DURATION_MS}
          maxMs={MAX_HOLD_DURATION_MS}
          step={0.5}
          onChange={ms =>
            useVfxStore.getState().updateHoldDuration(hold.id, ms)
          }
        />
      )}
      {hold && timed && (
        <SecondsField
          label={t('telestration.vfx.afterHold')}
          valueMs={endMs === undefined ? undefined : endMs - hold.sourceMs}
          minMs={MIN_AFTER_HOLD_MS}
          maxMs={clipMs === undefined ? undefined : clipMs - hold.sourceMs}
          step={0.5}
          onChange={ms => setEnd(hold.sourceMs + ms)}
          unset={{
            ms: clipMs === undefined ? undefined : clipMs - hold.sourceMs,
            onClear: () => set({ endMs: undefined }),
          }}
          nowMs={() => {
            const now = frameMs()
            return now === undefined ? undefined : now - hold.sourceMs
          }}
        />
      )}
      {!hold && (
        <>
          <SecondsField
            label={t('telestration.vfx.startTime')}
            valueMs={startMs}
            maxMs={endMs ?? clipMs}
            step={0.5}
            onChange={setStart}
            unset={{ ms: 0, onClear: () => set({ startMs: undefined }) }}
            nowMs={frameMs}
          />
          <SecondsField
            label={t('telestration.vfx.endTime')}
            valueMs={endMs}
            minMs={startMs}
            maxMs={clipMs}
            step={0.5}
            onChange={setEnd}
            unset={{ ms: clipMs, onClear: () => set({ endMs: undefined }) }}
            nowMs={frameMs}
          />
        </>
      )}
    </>
  )
}
