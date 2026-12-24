import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/**
 * A labelled field for a time in seconds, over a value in milliseconds that is
 * kept within [minMs, maxMs].
 *
 * What is typed counts once the field is left or Enter is pressed: on the way to
 * `12` the drawing must not end at `1`. Escape drops it. Leaving the field
 * without a usable number keeps the value, leaving it empty clears a value that
 * may be missing.
 */
export function SecondsField({
  label,
  valueMs,
  minMs = 0,
  maxMs = Number.POSITIVE_INFINITY,
  step,
  disabled = false,
  onChange,
  unset,
  nowMs,
}: {
  label: string
  valueMs: number | undefined
  minMs?: number
  maxMs?: number
  step: number
  disabled?: boolean
  onChange: (ms: number) => void
  /** Set when the value may be missing: what that comes to, and how to get
   *  there. */
  unset?: { ms: number | undefined; onClear: () => void }
  /** Set when the time on screen can be taken over. */
  nowMs?: () => number | undefined
}) {
  const { t } = useTranslation()
  const id = useId()
  const [draft, setDraft] = useState<string | null>(null)
  const inSeconds = (ms: number | undefined) =>
    ms === undefined ? '' : String(Math.round(ms / 10) / 100)

  const apply = (ms: number | undefined) => {
    // Zero is refused rather than rounded up where nothing can last that long.
    if (ms === undefined || !(ms >= 0) || (ms === 0 && minMs > 0)) return
    const next = Math.min(Math.max(ms, minMs), maxMs)
    if (next !== valueMs) onChange(next)
  }
  const onLeave = (field: HTMLInputElement) => {
    setDraft(null)
    if (draft === null || field.validity.badInput) return
    if (draft.trim() === '') {
      if (valueMs !== undefined) unset?.onClear()
    } else {
      apply(Math.round(Number(draft) * 1000))
    }
  }

  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <div className="flex gap-1.5">
        <Input
          id={id}
          type="number"
          min={minMs / 1000}
          max={Number.isFinite(maxMs) ? maxMs / 1000 : undefined}
          step={step}
          disabled={disabled}
          value={draft ?? inSeconds(valueMs)}
          placeholder={inSeconds(unset?.ms)}
          onChange={event => setDraft(event.target.value)}
          onBlur={event => onLeave(event.currentTarget)}
          onKeyDown={event => {
            if (event.key === 'Escape') setDraft(null)
            else if (event.key === 'Enter') event.currentTarget.blur()
          }}
          className="h-8 min-w-0 flex-1 border-divider-strong bg-panel-raised text-sm"
        />
        {nowMs && (
          <button
            type="button"
            onClick={() => apply(nowMs())}
            className="h-8 shrink-0 rounded border border-divider-strong px-2 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
          >
            {t('video.currentTime')}
          </button>
        )}
      </div>
    </div>
  )
}
