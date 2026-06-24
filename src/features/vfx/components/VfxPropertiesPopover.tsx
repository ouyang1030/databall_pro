import { useTranslation } from 'react-i18next'
import { Plus, Sliders, Trash2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Separator } from '@/components/ui/separator'
import { Slider } from '@/components/ui/slider'
import { cn } from '@/lib/utils'
import { useVfxVideo } from '../context/VfxVideoContext'
import { interpolateArrowAt, upsertArrowKeyframe } from '../lib/interpolation'
import { colorWithAlpha, useVfxStore } from '../store/vfxStore'
import { toolFor } from '../tools'
import type { ArrowEffect, TextEffect, VfxEffect, ZoneEffect } from '../types'

/**
 * Preset palette mirroring Tailwind's mid-saturation 400/500 stops — picked
 * for high contrast over typical broadcast video (grass, jerseys, ads).
 */
const COLOR_PRESETS = [
  '#facc15',
  '#22c55e',
  '#3b82f6',
  '#ef4444',
  '#a855f7',
  '#ffffff',
] as const

const RGBA_HEAD = /^rgba?\((\d+)\s*,\s*(\d+)\s*,\s*(\d+)/
const RGBA_ALPHA = /^rgba?\([^,]+,\s*[^,]+,\s*[^,]+,\s*([\d.]+)/

/** Extract the `#rrggbb` head from an `rgba(...)` string. */
function extractHex(color: string, fallback = '#facc15'): string {
  const m = RGBA_HEAD.exec(color)
  if (!m || !m[1] || !m[2] || !m[3]) return fallback
  const h = (n: number) => n.toString(16).padStart(2, '0')
  return `#${h(Number(m[1]))}${h(Number(m[2]))}${h(Number(m[3]))}`
}

function extractAlpha(color: string, fallback: number): number {
  const m = RGBA_ALPHA.exec(color)
  if (!m || !m[1]) return fallback
  const a = Number(m[1])
  return Number.isFinite(a) ? a : fallback
}

export function VfxPropertiesPopover() {
  const { t } = useTranslation()
  const selectedEffect = useVfxStore(s =>
    s.selectedEffectId
      ? (s.effects.find(e => e.id === s.selectedEffectId) ?? null)
      : null
  )

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          title={t('telestration.vfx.properties')}
          className={cn(
            'h-6 w-6 px-0',
            selectedEffect
              ? 'text-amber-300 hover:text-amber-200'
              : 'text-zinc-400 hover:text-zinc-100'
          )}
        >
          <Sliders className="h-3.5 w-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-72 bg-zinc-900 text-zinc-100 border-zinc-800"
      >
        {selectedEffect ? (
          <SelectedEditor effect={selectedEffect} />
        ) : (
          <DefaultsEditor />
        )}
      </PopoverContent>
    </Popover>
  )
}

// ─── Defaults editor ───────────────────────────────────────────────────────

function DefaultsEditor() {
  const { t } = useTranslation()
  const color = useVfxStore(s => s.defaults.color)
  const arrowWidth = useVfxStore(s => s.defaults.arrow.width)
  const textSize = useVfxStore(s => s.defaults.text.fontSize)
  const zoneFillAlpha = useVfxStore(s => s.defaults.zone.fillAlpha)

  return (
    <div className="space-y-4">
      <header className="flex items-center justify-between gap-2">
        <span className="text-xs uppercase tracking-wide text-zinc-500">
          {t('telestration.vfx.defaults')}
        </span>
      </header>
      <Separator className="bg-zinc-800" />

      <ColorSwatchPicker
        value={color}
        onChange={hex => useVfxStore.getState().setDefaultColor(hex)}
      />

      <NumberField
        label={`${t('telestration.vfx.arrowWidth')} (${arrowWidth}px)`}
        value={arrowWidth}
        min={1}
        max={12}
        onChange={v => useVfxStore.getState().setDefaultArrowWidth(v)}
      />

      <NumberField
        label={`${t('telestration.vfx.textSize')} (${textSize}px)`}
        value={textSize}
        min={10}
        max={48}
        onChange={v => useVfxStore.getState().setDefaultTextSize(v)}
      />

      <AlphaSlider
        label={`${t('telestration.vfx.zoneFillAlpha')} (${Math.round(zoneFillAlpha * 100)}%)`}
        value={zoneFillAlpha}
        onChange={a => useVfxStore.getState().setDefaultZoneFillAlpha(a)}
      />
    </div>
  )
}

// ─── Selected-effect editor ────────────────────────────────────────────────

function SelectedEditor({ effect }: { effect: VfxEffect }) {
  const { t } = useTranslation()
  // Single source of truth — when a new effect kind lands, its i18n key
  // is set in its tool descriptor and this popover picks it up for free.
  const kindLabel = t(toolFor(effect).i18nKey)

  return (
    <div className="space-y-4">
      <header className="flex items-center justify-between gap-2">
        <span className="text-xs uppercase tracking-wide text-zinc-500">
          {t('telestration.vfx.selected')}
        </span>
        <span className="text-sm font-medium">{kindLabel}</span>
      </header>
      <Separator className="bg-zinc-800" />

      {effect.kind === 'arrow' && <ArrowEditor effect={effect} />}
      {effect.kind === 'text' && <TextEditor effect={effect} />}
      {effect.kind === 'zone' && <ZoneEditor effect={effect} />}

      <Separator className="bg-zinc-800" />
      <TimeRangeEditor effect={effect} />

      <Separator className="bg-zinc-800" />
      <Button
        size="sm"
        variant="ghost"
        onClick={() => useVfxStore.getState().removeEffect(effect.id)}
        className="w-full justify-center gap-1.5 text-red-400 hover:bg-red-500/10 hover:text-red-300"
      >
        <Trash2 className="h-3.5 w-3.5" />
        {t('telestration.vfx.delete')}
      </Button>
    </div>
  )
}

function TimeRangeEditor({ effect }: { effect: VfxEffect }) {
  const { t } = useTranslation()
  const startS = effect.startMs != null ? effect.startMs / 1000 : ''
  const endS = effect.endMs != null ? effect.endMs / 1000 : ''
  const hasBounds = effect.startMs != null || effect.endMs != null

  const writeBound = (key: 'startMs' | 'endMs', raw: string) => {
    const num = Number.parseFloat(raw)
    useVfxStore.getState().updateEffect(effect.id, {
      [key]: Number.isFinite(num) ? num * 1000 : undefined,
    } as Partial<VfxEffect>)
  }

  return (
    <div className="space-y-2">
      <Label className="text-xs text-zinc-400">
        {t('telestration.vfx.timeRange')}
      </Label>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label className="text-[11px] text-zinc-500">
            {t('telestration.vfx.startTime')}
          </Label>
          <Input
            type="number"
            min={0}
            step={0.1}
            value={startS}
            placeholder="—"
            onChange={e => writeBound('startMs', e.target.value)}
            className="h-8 border-zinc-700 bg-zinc-800 text-sm"
          />
        </div>
        <div className="space-y-1">
          <Label className="text-[11px] text-zinc-500">
            {t('telestration.vfx.endTime')}
          </Label>
          <Input
            type="number"
            min={0}
            step={0.1}
            value={endS}
            placeholder="—"
            onChange={e => writeBound('endMs', e.target.value)}
            className="h-8 border-zinc-700 bg-zinc-800 text-sm"
          />
        </div>
      </div>
      {hasBounds && (
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            useVfxStore.getState().updateEffect(effect.id, {
              startMs: undefined,
              endMs: undefined,
            } as Partial<VfxEffect>)
          }
          className="h-7 w-full text-xs text-zinc-400 hover:text-zinc-100"
        >
          {t('telestration.vfx.alwaysVisible')}
        </Button>
      )}
    </div>
  )
}

function ArrowEditor({ effect }: { effect: ArrowEffect }) {
  const { t } = useTranslation()
  const hex = extractHex(effect.color)
  const video = useVfxVideo()
  const keyframes = effect.keyframes ?? []

  const captureKeyframe = () => {
    if (!video) return
    const currentMs = video.currentTime * 1000
    const { start, end } = interpolateArrowAt(effect, currentMs)
    const next = upsertArrowKeyframe(effect.keyframes, {
      tMs: currentMs,
      start,
      end,
    })
    useVfxStore.getState().updateEffect(effect.id, { keyframes: next })
  }

  const removeKeyframe = (tMs: number) => {
    const next = keyframes.filter(kf => kf.tMs !== tMs)
    useVfxStore.getState().updateEffect(effect.id, {
      keyframes: next.length > 0 ? next : undefined,
    } as Partial<ArrowEffect>)
  }

  return (
    <>
      <ColorSwatchPicker
        value={hex}
        onChange={newHex =>
          useVfxStore.getState().updateEffect(effect.id, {
            color: colorWithAlpha(newHex, 0.95),
          })
        }
      />
      <NumberField
        label={`${t('telestration.vfx.arrowWidth')} (${effect.width}px)`}
        value={effect.width}
        min={1}
        max={12}
        onChange={v =>
          useVfxStore.getState().updateEffect(effect.id, { width: v })
        }
      />

      <Separator className="bg-zinc-800" />
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label className="text-xs text-zinc-400">
            {t('telestration.vfx.keyframes')}
          </Label>
          <span className="text-[11px] text-zinc-500">{keyframes.length}</span>
        </div>
        <Button
          size="sm"
          variant="ghost"
          disabled={!video}
          onClick={captureKeyframe}
          className="h-8 w-full justify-center gap-1.5 border border-zinc-700 text-xs text-zinc-100 hover:bg-zinc-800"
        >
          <Plus className="h-3.5 w-3.5" />
          {t('telestration.vfx.captureKeyframe')}
        </Button>
        {keyframes.length > 0 && (
          <ul className="max-h-32 space-y-1 overflow-y-auto pr-1">
            {keyframes.map(kf => (
              <li
                key={kf.tMs}
                className="flex items-center justify-between rounded border border-zinc-800 bg-zinc-800/60 px-2 py-1 text-xs"
              >
                <span className="font-mono text-zinc-300">
                  {(kf.tMs / 1000).toFixed(2)}s
                </span>
                <button
                  type="button"
                  onClick={() => removeKeyframe(kf.tMs)}
                  title={t('telestration.vfx.deleteKeyframe')}
                  className="rounded p-0.5 text-zinc-500 hover:bg-red-500/10 hover:text-red-400"
                >
                  <X className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {keyframes.length === 0 && (
          <p className="text-[11px] leading-relaxed text-zinc-500">
            {t('telestration.vfx.keyframesHint')}
          </p>
        )}
      </div>
    </>
  )
}

function TextEditor({ effect }: { effect: TextEffect }) {
  const { t } = useTranslation()
  const hex = extractHex(effect.color)

  return (
    <>
      <ColorSwatchPicker
        value={hex}
        onChange={newHex =>
          useVfxStore.getState().updateEffect(effect.id, {
            color: colorWithAlpha(newHex, 0.95),
          })
        }
      />
      <div className="space-y-2">
        <Label className="text-xs text-zinc-400">
          {t('telestration.vfx.textContent')}
        </Label>
        <Input
          value={effect.text}
          onChange={e =>
            useVfxStore
              .getState()
              .updateEffect(effect.id, { text: e.target.value })
          }
          className="h-8 bg-zinc-800 border-zinc-700 text-sm"
        />
      </div>
      <NumberField
        label={`${t('telestration.vfx.textSize')} (${effect.fontSize}px)`}
        value={effect.fontSize}
        min={10}
        max={48}
        onChange={v =>
          useVfxStore.getState().updateEffect(effect.id, { fontSize: v })
        }
      />
    </>
  )
}

function ZoneEditor({ effect }: { effect: ZoneEffect }) {
  const { t } = useTranslation()
  const hex = extractHex(effect.stroke)
  const fillAlpha = extractAlpha(effect.fill, 0.25)

  const repaintBoth = (nextHex: string, nextAlpha: number) =>
    useVfxStore.getState().updateEffect(effect.id, {
      stroke: colorWithAlpha(nextHex, 0.95),
      fill: colorWithAlpha(nextHex, nextAlpha),
    })

  return (
    <>
      <ColorSwatchPicker
        value={hex}
        onChange={newHex => repaintBoth(newHex, fillAlpha)}
      />
      <AlphaSlider
        label={`${t('telestration.vfx.zoneFillAlpha')} (${Math.round(fillAlpha * 100)}%)`}
        value={fillAlpha}
        onChange={a => repaintBoth(hex, a)}
      />
    </>
  )
}

// ─── Shared controls ───────────────────────────────────────────────────────

function ColorSwatchPicker({
  value,
  onChange,
}: {
  value: string
  onChange: (hex: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2">
      <Label className="text-xs text-zinc-400">
        {t('telestration.vfx.color')}
      </Label>
      <div className="flex gap-1.5">
        {COLOR_PRESETS.map(hex => (
          <button
            key={hex}
            type="button"
            onClick={() => onChange(hex)}
            aria-label={hex}
            aria-pressed={value.toLowerCase() === hex.toLowerCase()}
            className={cn(
              'h-7 w-7 rounded-full border-2 transition',
              value.toLowerCase() === hex.toLowerCase()
                ? 'border-zinc-100 scale-110'
                : 'border-zinc-700 hover:border-zinc-500'
            )}
            style={{ backgroundColor: hex }}
          />
        ))}
      </div>
    </div>
  )
}

function NumberField({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  onChange: (value: number) => void
}) {
  return (
    <div className="space-y-2">
      <Label className="text-xs text-zinc-400">{label}</Label>
      <Input
        type="number"
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={e => {
          const v = Number(e.target.value)
          if (Number.isFinite(v)) onChange(v)
        }}
        className="h-8 bg-zinc-800 border-zinc-700 text-sm"
      />
    </div>
  )
}

function AlphaSlider({
  label,
  value,
  onChange,
}: {
  label: string
  value: number
  onChange: (alpha: number) => void
}) {
  return (
    <div className="space-y-2">
      <Label className="text-xs text-zinc-400">{label}</Label>
      <Slider
        min={0}
        max={100}
        step={5}
        value={[Math.round(value * 100)]}
        onValueChange={v => {
          const pct = v[0]
          if (pct !== undefined) onChange(pct / 100)
        }}
      />
    </div>
  )
}
