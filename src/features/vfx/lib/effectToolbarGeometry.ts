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
const EDGE_PX = 4
const BAR_HEIGHT_PX = 32
/** Half of the bar with all its buttons; `left` is its middle. */
const BAR_HALF_WIDTH_PX = 92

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
    return { ...effect, points: resolved.points }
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

/** Null when the camera has left the drawing behind. */
export function effectToolbarPosition(
  effect: VfxEffect,
  dims: VideoOverlayDimensions,
  textBbox?: { x: number; y: number; w: number; h: number }
): EffectToolbarPosition | null {
  const bounds = effectBoundsPx(effect, dims, textBbox)
  if (
    bounds &&
    (bounds.maxX < 0 ||
      bounds.minX > dims.width ||
      bounds.maxY < 0 ||
      bounds.minY > dims.height)
  ) {
    return null
  }
  const centerX = bounds ? (bounds.minX + bounds.maxX) / 2 : dims.width / 2
  const topRaw = bounds ? bounds.minY - GAP_PX - BAR_HEIGHT_PX : GAP_PX
  const minLeft = EDGE_PX + BAR_HALF_WIDTH_PX
  return {
    left: Math.max(minLeft, Math.min(dims.width - minLeft, centerX)),
    top: Math.max(
      EDGE_PX,
      Math.min(dims.height - BAR_HEIGHT_PX - EDGE_PX, topRaw)
    ),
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
  const position = effect && effectToolbarPosition(effect, dims, textBbox)
  if (!position) {
    element.style.visibility = 'hidden'
    return
  }
  if (element.style.visibility !== 'visible') {
    element.style.visibility = 'visible'
  }
  const left = `${position.left}px`
  const top = `${position.top}px`
  if (element.style.left !== left) element.style.left = left
  if (element.style.top !== top) element.style.top = top
}
