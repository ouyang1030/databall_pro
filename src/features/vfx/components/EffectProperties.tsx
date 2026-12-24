import { useEffect, useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useVfxStore } from '@/shared/stores/vfxStore'
import { resolveArrowLook } from '../drawers/drawArrow'
import { shaftMToWidth, widthToShaftM } from '../lib/arrowStyle'
import { isDynamicEffect } from '../lib/effectClassify'
import { canLockToGround, isLockedToGround } from '../lib/groundLock'
import { recolored } from '../lib/hexColor'
import { DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS } from '../lib/spotlightTrail'
import type { VfxEffect } from '../types'
import { ArrowLookControls } from './ArrowLookControls'
import { DistanceDisplayControl } from './DistanceDisplayControl'
import {
  ColorPresetRow,
  FontSizePresetRow,
  MagnifierZoomPresetRow,
  StrokeWidthPresetRow,
  SwitchRow,
  TrackedPlayerRingStyleRow,
  ZoneFillStyleRow,
} from './lookControls'
import { ShineControls } from './ShineControls'

/** Changes one drawing: an undo step of its own, unless a gesture is open. */
const change =
  <E extends VfxEffect>({ id }: E) =>
  (patch: Partial<E>) =>
    useVfxStore.getState().updateEffect(id, patch as Partial<VfxEffect>)

function Color({
  color,
  onColor,
  labelKey,
}: {
  color: string
  onColor: (color: string) => void
  labelKey?: string
}) {
  return (
    <ColorPresetRow
      color={color}
      onColor={hex => onColor(recolored(color, hex))}
      labelKey={labelKey}
    />
  )
}

/** The text of a label. The picture shows it while it is typed; one visit to the
 *  field is one undo step, and Escape brings the old text back. */
function TextContent({
  text,
  onText,
}: {
  text: string
  onText: (text: string) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const [draft, setDraft] = useState<string | null>(null)
  // The field can go with the drawing, without a blur.
  useEffect(() => () => useVfxStore.getState().commitGesture(), [])
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {t('telestration.vfx.textContent')}
      </Label>
      <Input
        id={id}
        value={draft ?? text}
        onFocus={() => useVfxStore.getState().beginGesture()}
        onBlur={() => {
          setDraft(null)
          useVfxStore.getState().commitGesture()
        }}
        onChange={event => {
          setDraft(event.target.value)
          // Without any text there would be nothing left to select.
          if (event.target.value.trim()) onText(event.target.value)
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') useVfxStore.getState().cancelGesture()
          else if (event.key === 'Enter') event.currentTarget.blur()
        }}
        className="h-8 border-divider-strong bg-panel-raised text-sm"
      />
    </div>
  )
}

/** The settings the tool of a drawing has. */
function Look({ effect }: { effect: VfxEffect }): ReactNode {
  const { t } = useTranslation()
  switch (effect.kind) {
    case 'arrow': {
      const set = change(effect)
      const { head, dashed } = resolveArrowLook(effect)
      return (
        <>
          <ArrowLookControls
            head={head}
            dashed={dashed}
            width={effect.width}
            onHead={value => set({ head: value })}
            onDashed={value => set({ dashed: value })}
            onWidth={width => set({ width })}
          />
          <Color color={effect.color} onColor={color => set({ color })} />
          <ShineControls
            value={effect.shine ?? null}
            onChange={shine => set({ shine: shine ?? undefined })}
          />
          <DistanceDisplayControl
            showDistance={effect.showDistance ?? false}
            onShowDistance={showDistance => set({ showDistance })}
          />
        </>
      )
    }
    case 'arc3d': {
      const set = change(effect)
      return (
        <>
          <ArrowLookControls
            head="single"
            showHead={false}
            dashed={effect.dashed ?? false}
            width={shaftMToWidth(effect.shaftWidthM)}
            onHead={() => undefined}
            onDashed={dashed => set({ dashed })}
            onWidth={width => set({ shaftWidthM: widthToShaftM(width) })}
          />
          <Color color={effect.color} onColor={color => set({ color })} />
          <ShineControls
            value={effect.shine ?? null}
            onChange={shine => set({ shine: shine ?? undefined })}
          />
          <DistanceDisplayControl
            showDistance={effect.showDistance ?? false}
            onShowDistance={showDistance => set({ showDistance })}
          />
        </>
      )
    }
    case 'freeForm': {
      const set = change(effect)
      return (
        <>
          <Color color={effect.color} onColor={color => set({ color })} />
          <StrokeWidthPresetRow
            width={effect.width}
            onWidth={width => set({ width })}
          />
        </>
      )
    }
    case 'movePlayer': {
      const set = change(effect)
      return (
        <>
          <Color
            color={effect.arrowColor}
            onColor={arrowColor => set({ arrowColor })}
          />
          <StrokeWidthPresetRow
            width={effect.arrowWidth}
            onWidth={arrowWidth => set({ arrowWidth })}
          />
        </>
      )
    }
    case 'text': {
      const set = change(effect)
      return (
        <>
          <TextContent text={effect.text} onText={text => set({ text })} />
          <Color color={effect.color} onColor={color => set({ color })} />
          <FontSizePresetRow
            fontSize={effect.fontSize}
            onFontSize={fontSize => set({ fontSize })}
          />
        </>
      )
    }
    case 'timer': {
      const set = change(effect)
      return (
        <>
          <Color color={effect.color} onColor={color => set({ color })} />
          <FontSizePresetRow
            fontSize={effect.fontSize}
            onFontSize={fontSize => set({ fontSize })}
          />
        </>
      )
    }
    case 'zone': {
      const set = change(effect)
      return (
        <>
          <ZoneFillStyleRow
            style={effect.fillStyle ?? 'solid'}
            color={effect.color}
            onStyle={fillStyle => set({ fillStyle })}
          />
          <Color
            labelKey="telestration.vfx.zoneFillColor"
            color={effect.color}
            onColor={color => set({ color })}
          />
          <Color
            labelKey="telestration.vfx.zoneBorderColor"
            color={effect.stroke}
            onColor={stroke => set({ stroke })}
          />
          <Color
            labelKey="telestration.vfx.zoneShineColor"
            color={effect.shineColor ?? '#ffffff'}
            onColor={shineColor => set({ shineColor })}
          />
          <DistanceDisplayControl
            showDistance={effect.showDistance ?? false}
            onShowDistance={showDistance => set({ showDistance })}
          />
          <DistanceDisplayControl
            labelKey="telestration.vfx.zoneShowArea"
            showDistance={effect.showArea ?? false}
            onShowDistance={showArea => set({ showArea })}
          />
        </>
      )
    }
    case 'magnifier': {
      const set = change(effect)
      return (
        <>
          <Color color={effect.border} onColor={border => set({ border })} />
          <MagnifierZoomPresetRow
            zoom={effect.zoom}
            onZoom={zoom => set({ zoom })}
          />
        </>
      )
    }
    case 'spotlight': {
      const set = change(effect)
      return (
        <>
          <TrackedPlayerRingStyleRow
            style={effect.ringStyle}
            color={effect.color}
            onStyle={ringStyle => set({ ringStyle })}
          />
          <Color color={effect.color} onColor={color => set({ color })} />
          <SwitchRow
            label={t('telestration.vfx.trail')}
            hint={t('telestration.vfx.trailHint', {
              seconds: DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS / 1000,
            })}
            checked={effect.trail !== undefined}
            onChange={on =>
              set({
                trail: on
                  ? { durationMs: DEFAULT_SPOTLIGHT_TRAIL_DURATION_MS }
                  : undefined,
              })
            }
          />
        </>
      )
    }
    case 'linkedRings':
    case 'formationArea': {
      const set = change(effect)
      return (
        <>
          <TrackedPlayerRingStyleRow
            style={effect.ringStyle}
            color={effect.color}
            onStyle={ringStyle => set({ ringStyle })}
          />
          <Color color={effect.color} onColor={color => set({ color })} />
          <DistanceDisplayControl
            showDistance={effect.showDistance ?? false}
            onShowDistance={showDistance => set({ showDistance })}
          />
        </>
      )
    }
    case 'manMark': {
      const set = change(effect)
      return (
        <>
          <TrackedPlayerRingStyleRow
            style={effect.ringStyle}
            color="#f87171"
            onStyle={ringStyle => set({ ringStyle })}
          />
          <DistanceDisplayControl
            showDistance={effect.showDistance ?? false}
            onShowDistance={showDistance => set({ showDistance })}
          />
        </>
      )
    }
    case 'playerPlate': {
      const set = change(effect)
      return (
        <>
          <Color color={effect.color} onColor={color => set({ color })} />
          <SwitchRow
            label={t('telestration.vfx.playerPlateShowSpeed')}
            checked={effect.showSpeed}
            onChange={showSpeed => set({ showSpeed })}
          />
        </>
      )
    }
    case 'terrainLine':
    case 'visionCone':
    case 'arrow3d': {
      const set = change(effect)
      return <Color color={effect.color} onColor={color => set({ color })} />
    }
  }
}

export interface EffectPropertiesProps {
  effect: VfxEffect
  /** Tie the drawing to the pitch where it is now, or to the screen. */
  onLockToGround: (locked: boolean) => void
}

/** What can be changed on a finished drawing besides its place and its time. */
export function EffectProperties({
  effect,
  onLockToGround,
}: EffectPropertiesProps) {
  const { t } = useTranslation()
  return (
    <>
      <Look effect={effect} />
      {canLockToGround(effect) && !isDynamicEffect(effect) && (
        <SwitchRow
          label={t('telestration.vfx.lockToPitch')}
          hint={t('telestration.vfx.distanceNeedsCalibration')}
          checked={isLockedToGround(effect)}
          onChange={onLockToGround}
        />
      )}
    </>
  )
}
