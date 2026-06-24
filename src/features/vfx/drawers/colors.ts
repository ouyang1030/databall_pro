import type { TeamIndex, DetectionClass } from '../types'

/** Stroke colour for VFX overlays grouped by team. */
export const TEAM_STROKE: Record<TeamIndex, string> = {
  0: 'rgba(96, 165, 250, 0.95)',
  1: 'rgba(248, 113, 113, 0.95)',
}

/** Translucent fill for VFX overlays grouped by team. */
export const TEAM_FILL: Record<TeamIndex, string> = {
  0: 'rgba(59, 130, 246, 0.30)',
  1: 'rgba(239, 68, 68, 0.30)',
}

/** Fallback when a detection has no team (referee, ball, low-confidence player). */
export const NEUTRAL_STROKE = 'rgba(255, 255, 255, 0.9)'
export const NEUTRAL_FILL = 'rgba(229, 231, 235, 0.20)'

/** Bounding-box debug colour, keyed by class (independent of team). */
export const CLASS_STROKE: Record<DetectionClass, string> = {
  player: 'rgba(255, 255, 255, 0.95)',
  goalkeeper: 'rgba(250, 204, 21, 0.95)',
  referee: 'rgba(249, 115, 22, 0.95)',
  ball: 'rgba(239, 68, 68, 0.95)',
}
