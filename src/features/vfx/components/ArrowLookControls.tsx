import { useTranslation } from 'react-i18next'
import { Minus, MoveRight } from 'lucide-react'

import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import {
  ARROW_WIDTH_PRESETS,
  nearestWidthKey,
  type ArrowWidthKey,
} from '../lib/arrowStyle'
import type { ArrowHead } from '../types'

/** Head placement options. `double` is intentionally omitted — retired from
 *  the UI (legacy double-headed arrows still render, but none can be made). */
const HEAD_OPTIONS: readonly {
  head: ArrowHead
  icon: typeof MoveRight
  i18nKey: string
}[] = [
  {
    head: 'single',
    icon: MoveRight,
    i18nKey: 'telestration.vfx.arrowHeadSingle',
  },
  { head: 'none', icon: Minus, i18nKey: 'telestration.vfx.arrowHeadNone' },
]

export interface ArrowLookControlsProps {
  head: ArrowHead
  dashed: boolean
  width: number
  onHead: (head: ArrowHead) => void
  onDashed: (dashed: boolean) => void
  onWidth: (width: number) => void
  /** Accent colour scheme — `sky` for the toolbar tile, `amber` for the
   *  selected-effect properties editor, matching their surroundings. */
  accent?: 'sky' | 'amber'
  /** Show the arrowhead placement control. Hidden for the lob arrow, which is
   *  always single-headed. Defaults to true. */
  showHead?: boolean
}

/**
 * The shared arrow-look controls: head placement, line style (solid/dashed),
 * and width preset (thin / medium / thick). Rendered identically in the
 * toolbar arrow settings popover and the selected-effect properties editor,
 * so all three arrow tools (straight / dribble / lob) present one vocabulary.
 * Heads are limited to single / none (double was retired).
 */
export function ArrowLookControls({
  head,
  dashed,
  width,
  onHead,
  onDashed,
  onWidth,
  accent = 'sky',
  showHead = true,
}: ArrowLookControlsProps) {
  const { t } = useTranslation()
  const activeCls =
    accent === 'amber'
      ? 'border-amber-400/60 bg-amber-400/10 text-amber-300'
      : 'border-sky-500/60 bg-sky-500/10 text-sky-300'
  const idleCls =
    'border-divider-strong text-muted-foreground hover:border-divider-strong hover:text-foreground'
  const widthKey: ArrowWidthKey = nearestWidthKey(width)

  return (
    <div className="space-y-3">
      {showHead && (
        <div className="space-y-1.5">
          <Label className="text-xs text-muted-foreground">
            {t('telestration.vfx.arrowHead')}
          </Label>
          <div className="grid grid-cols-2 gap-1">
            {HEAD_OPTIONS.map(({ head: value, icon: Icon, i18nKey }) => (
              <button
                key={value}
                type="button"
                onClick={() => onHead(value)}
                aria-pressed={head === value}
                title={t(i18nKey)}
                className={cn(
                  'flex h-8 items-center justify-center rounded border transition-colors',
                  head === value ? activeCls : idleCls
                )}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <Label className="text-xs text-muted-foreground">
          {t('telestration.vfx.arrowStroke')}
        </Label>
        <div className="grid grid-cols-2 gap-1">
          {([false, true] as const).map(value => (
            <button
              key={String(value)}
              type="button"
              onClick={() => onDashed(value)}
              aria-pressed={dashed === value}
              aria-label={t(
                value
                  ? 'telestration.vfx.arrowStrokeDashed'
                  : 'telestration.vfx.arrowStrokeSolid'
              )}
              title={t(
                value
                  ? 'telestration.vfx.arrowStrokeDashed'
                  : 'telestration.vfx.arrowStrokeSolid'
              )}
              className={cn(
                'flex h-8 items-center justify-center rounded border transition-colors',
                dashed === value ? activeCls : idleCls
              )}
            >
              <svg width="28" height="8" viewBox="0 0 28 8" aria-hidden>
                <line
                  x1="2"
                  y1="4"
                  x2="26"
                  y2="4"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeDasharray={value ? '5 4' : undefined}
                />
              </svg>
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-1.5">
        <Label className="text-xs text-muted-foreground">
          {t('telestration.vfx.arrowWidth')}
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
                widthKey === preset.key ? activeCls : idleCls
              )}
            >
              {t(preset.i18nKey)}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
