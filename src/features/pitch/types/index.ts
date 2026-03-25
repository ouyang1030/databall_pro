/**
 * Pitch feature types
 */

// Re-export tracking types from shared
export type {
  PlayerPosition,
  BallPosition,
  TrackingFrame,
} from '@/shared/types'

export interface PitchDimensions {
  width: number
  length: number
}
