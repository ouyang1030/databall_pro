import { useTranslation } from 'react-i18next'
import { Circle, Square, X } from 'lucide-react'

import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import type { ShineSpec } from '../types'

/** Colour presets for the shine marker (mirrors the arrow palette). */
const SHINE_COLORS = [
  '#facc15',
  '#22c55e',
  '#3b82f6',
  '#ef4444',
  '#a855f7',
  '#ffffff',
] as const

const DEFAULT_SHINE_COLOR = '#ffffff'

export interface ShineControlsProps {
  value: ShineSpec | null
  onChange: (value: ShineSpec | null) => void
  accent?: 'sky' | 'amber'
}

/**
 * Shine controls: turn the flowing marker off, or pick a circle / square, plus
 * its colour. Rendered in both the toolbar arrow settings popover (writing the
 * shape default) and the selected-effect properties editor (writing the one
 * effect). Shared so the two stay identical.
 */
export function ShineControls({
  value,
  onChange,
  accent = 'sky',
}: ShineControlsProps) {
  const { t } = useTranslation()
  const activeCls =
    accent === 'amber'
      ? 'border-amber-400/60 bg-amber-400/10 text-amber-300'
      : 'border-sky-500/60 bg-sky-500/10 text-sky-300'
  const idleCls =
    'border-zinc-700 text-zinc-400 hover:border-zinc-500 hover:text-zinc-200'
  const color = value?.color ?? DEFAULT_SHINE_COLOR

  const options: readonly {
    key: 'off' | 'circle' | 'square'
    icon: typeof Circle
    i18nKey: string
    on: () => void
    active: boolean
  }[] = [
    {
      key: 'off',
      icon: X,
      i18nKey: 'telestration.vfx.shineOff',
      on: () => onChange(null),
      active: value == null,
    },
    {
      key: 'circle',
      icon: Circle,
      i18nKey: 'telestration.vfx.shineCircle',
      on: () => onChange({ shape: 'circle', color }),
      active: value?.shape === 'circle',
    },
    {
      key: 'square',
      icon: Square,
      i18nKey: 'telestration.vfx.shineSquare',
      on: () => onChange({ shape: 'square', color }),
      active: value?.shape === 'square',
    },
  ]

  return (
    <div className="space-y-1.5">
      <Label className="text-xs text-zinc-400">
        {t('telestration.vfx.shine')}
      </Label>
      <div className="grid grid-cols-3 gap-1">
        {options.map(({ key, icon: Icon, i18nKey, on, active }) => (
          <button
            key={key}
            type="button"
            onClick={on}
            aria-pressed={active}
            title={t(i18nKey)}
            className={cn(
              'flex h-8 items-center justify-center rounded border transition-colors',
              active ? activeCls : idleCls
            )}
          >
            <Icon className="h-3.5 w-3.5" />
          </button>
        ))}
      </div>
      {value != null && (
        <div className="flex gap-1.5 pt-0.5">
          {SHINE_COLORS.map(hex => (
            <button
              key={hex}
              type="button"
              onClick={() => onChange({ shape: value.shape, color: hex })}
              aria-label={hex}
              aria-pressed={color.toLowerCase() === hex.toLowerCase()}
              className={cn(
                'h-5 w-5 rounded-full border-2 transition',
                color.toLowerCase() === hex.toLowerCase()
                  ? 'scale-110 border-zinc-100'
                  : 'border-zinc-700 hover:border-zinc-500'
              )}
              style={{ backgroundColor: hex }}
            />
          ))}
        </div>
      )}
    </div>
  )
}
