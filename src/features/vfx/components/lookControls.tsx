import { useId } from 'react'
import { useTranslation } from 'react-i18next'

import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { ARROW_WIDTH_PRESETS, nearestWidthKey } from '../lib/arrowStyle'
import { sameRgb } from '../lib/hexColor'
import type { TrackedPlayerRingStyle, ZoneFillStyle } from '../types'

/**
 * The rows that set how a drawing looks. A tool tile uses them for the drawings
 * still to come (`RightPanel`), the floating bar for the one that is selected
 * (`EffectProperties`).
 */

/** Readable on broadcast pictures. */
const COLOR_PRESETS = [
  '#facc15',
  '#22c55e',
  '#3b82f6',
  '#ef4444',
  '#a855f7',
  '#ffffff',
] as const

export function ColorPresetRow({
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
            aria-pressed={sameRgb(color, hex)}
            className={cn(
              'h-6 w-6 rounded-full border-2 transition',
              sameRgb(color, hex)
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

export function ZoneFillStyleRow({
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
export function TrackedPlayerRingStyleRow({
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

export function SwitchRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string
  hint?: string
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <div
      title={hint}
      className={cn(
        'flex items-center justify-between gap-3 rounded border px-2.5 py-2 transition-colors',
        checked
          ? 'border-sky-500/60 bg-sky-500/10'
          : 'border-border bg-workspace/40 hover:border-divider-strong'
      )}
    >
      <Label
        className={cn(
          'min-w-0 text-xs transition-colors',
          checked ? 'text-sky-300' : 'text-foreground'
        )}
      >
        {label}
      </Label>
      <Switch
        className="data-[state=checked]:bg-sky-500 focus-visible:ring-sky-500/35"
        size="sm"
        checked={checked}
        onCheckedChange={onChange}
        aria-label={label}
      />
    </div>
  )
}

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

export function MagnifierZoomPresetRow({
  zoom,
  onZoom,
}: {
  zoom: number
  onZoom: (zoom: number) => void
}) {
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
            onClick={() => onZoom(preset.value)}
            aria-label={`${t(preset.i18nKey)} ${preset.value}×`}
            aria-pressed={selected === preset.value}
            className={cn(
              'flex h-7 items-center justify-center rounded border text-[11px] tabular-nums transition-colors',
              selected === preset.value
                ? 'border-sky-500/60 bg-sky-500/10 text-sky-300'
                : 'border-divider-strong text-muted-foreground hover:text-foreground'
            )}
          >
            {preset.value}×
          </button>
        ))}
      </div>
    </div>
  )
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

export function StrokeWidthPresetRow({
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

export function FontSizePresetRow({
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
