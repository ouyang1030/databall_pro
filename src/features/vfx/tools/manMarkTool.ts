import { Users } from 'lucide-react'

import type { VideoOverlayDimensions } from '../components/VideoOverlay'
import { drawManMark, resolveManMarkPlayer } from '../drawers/drawManMark'
import { pointToSegmentDistance, toPixel } from '../lib/hitTest'
import type { ManMarkEffect, Vec2Norm } from '../types'
import type { HitTestOptions, VfxToolDescriptor } from './types'

function hitRolePair(
  effect: ManMarkEffect,
  point: Vec2Norm,
  dims: VideoOverlayDimensions,
  opts: HitTestOptions
): boolean {
  const staticSnapshot = effect.tracking === false
  const defender =
    staticSnapshot && effect.defenderCenter
      ? { feet: effect.defenderCenter, opacity: 1, bboxWNorm: 0.025 }
      : resolveManMarkPlayer(
          opts.detections ?? [],
          effect.defenderTrackId,
          opts.trackAnchorAt
        )
  const attacker =
    staticSnapshot && effect.attackerCenter
      ? { feet: effect.attackerCenter, opacity: 1, bboxWNorm: 0.025 }
      : resolveManMarkPlayer(
          opts.detections ?? [],
          effect.attackerTrackId,
          opts.trackAnchorAt
        )
  if (!defender || !attacker) return false
  if (Math.min(defender.opacity, attacker.opacity) <= 0) return false

  const cursorPx = toPixel(point, dims)
  const defenderPx = toPixel(defender.feet, dims)
  const attackerPx = toPixel(attacker.feet, dims)
  if (
    pointToSegmentDistance(cursorPx, defenderPx, attackerPx) <=
    opts.hitToleranceCSS
  ) {
    return true
  }

  const roleHit = (center: Vec2Norm, bboxWNorm: number): boolean => {
    const centerPx = toPixel(center, dims)
    const ringRadius = Math.max(bboxWNorm * dims.width * 0.7, 12)
    return (
      Math.hypot(cursorPx[0] - centerPx[0], cursorPx[1] - centerPx[1]) <=
      ringRadius + opts.hitToleranceCSS
    )
  }

  return (
    roleHit(defender.feet, defender.bboxWNorm) ||
    roleHit(attacker.feet, attacker.bboxWNorm)
  )
}

export const manMarkTool: VfxToolDescriptor<ManMarkEffect> = {
  kind: 'manMark',
  toolMode: 'manMark',
  icon: Users,
  i18nKey: 'telestration.vfx.manMark',
  category: 'tactics',

  draw: drawManMark,

  // Resolve the same exact-frame pair used by the drawer so selection follows
  // both players after playback, seeking and pause/resume transitions.
  hitTest(effect, point, dims, opts) {
    return hitRolePair(effect, point, dims, opts)
  },

  // Selection highlight isn't drawn from stored geometry (the pair's position
  // lives in the frame's detections, resolved by the drawer). Man-mark effects
  // are managed via the timeline; no stored-geometry outline to render.
  drawSelection() {
    return
  },
}
