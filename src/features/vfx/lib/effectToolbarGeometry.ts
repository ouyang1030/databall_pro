import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { resolveManMarkPlayer } from '../drawers/drawManMark'
import { resolveRingNodes } from '../drawers/drawLinkedRings'
import { resolveZoneVertices } from '../drawers/drawZone'
import type { GeometryContext } from '../drawers/types'
import type { VfxEffect } from '../types'
import { effectBoundsPx } from './moveEffect'

export interface EffectToolbarPosition {
  left: number
  top: number
}

const GAP_PX = 12
const BAR_HEIGHT_PX = 32

/**
 * Materialize per-frame tracking geometry for the authoring toolbar. The
 * canvas drawer and HTML control now share the same exact-time anchors.
 */
export function resolveEffectForToolbar(
  effect: VfxEffect,
  dctx: GeometryContext
): VfxEffect | null {
  if (effect.kind === 'zone') {
    const resolved = resolveZoneVertices(effect, dctx)
    if (resolved.opacity <= 0) return null
    return {
      ...effect,
      points: resolved.points,
      pointsField: undefined,
    }
  }

  if (effect.kind === 'linkedRings' || effect.kind === 'formationArea') {
    const nodes = resolveRingNodes(
      effect.nodes,
      dctx.detections,
      dctx.trackAnchorAt
    )
    if (nodes.some(node => node.opacity <= 0)) return null
    return {
      ...effect,
      nodes: effect.nodes.map((node, index) => ({
        ...node,
        center: nodes[index]?.center ?? node.center,
      })),
    }
  }

  if (effect.kind === 'manMark' && effect.tracking !== false) {
    const defender = resolveManMarkPlayer(
      dctx.detections,
      effect.defenderTrackId,
      dctx.trackAnchorAt
    )
    const attacker = resolveManMarkPlayer(
      dctx.detections,
      effect.attackerTrackId,
      dctx.trackAnchorAt
    )
    if (!defender || !attacker) return null
    return {
      ...effect,
      tracking: false,
      defenderCenter: defender.feet,
      attackerCenter: attacker.feet,
    }
  }

  return effect
}

export function effectToolbarPosition(
  effect: VfxEffect,
  dims: VideoOverlayDimensions,
  textBbox?: { x: number; y: number; w: number; h: number }
): EffectToolbarPosition {
  const bounds = effectBoundsPx(effect, dims, textBbox)
  const centerX = bounds ? (bounds.minX + bounds.maxX) / 2 : dims.width / 2
  const topRaw = bounds ? bounds.minY - GAP_PX - BAR_HEIGHT_PX : GAP_PX
  return {
    left: Math.max(4, Math.min(dims.width - 4, centerX)),
    top: Math.max(4, Math.min(dims.height - BAR_HEIGHT_PX - 4, topRaw)),
  }
}

/** Avoid React state churn at video frame rate; update only changed pixels. */
export function applyEffectToolbarPosition(
  element: HTMLDivElement | null,
  effect: VfxEffect | null,
  dims: VideoOverlayDimensions,
  textBbox?: { x: number; y: number; w: number; h: number }
): void {
  if (!element) return
  if (!effect) {
    element.style.visibility = 'hidden'
    return
  }
  if (element.style.visibility !== 'visible') {
    element.style.visibility = 'visible'
  }
  const position = effectToolbarPosition(effect, dims, textBbox)
  const left = `${position.left}px`
  const top = `${position.top}px`
  if (element.style.left !== left) element.style.left = left
  if (element.style.top !== top) element.style.top = top
}
