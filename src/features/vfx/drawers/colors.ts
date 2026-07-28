import type { DetectionClass } from '../types'

/** Bounding-box debug colour, keyed by class (independent of team). */
export const CLASS_STROKE: Record<DetectionClass, string> = {
  player: 'rgba(255, 255, 255, 0.95)',
  goalkeeper: 'rgba(250, 204, 21, 0.95)',
  referee: 'rgba(249, 115, 22, 0.95)',
  ball: 'rgba(239, 68, 68, 0.95)',
}
