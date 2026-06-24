/**
 * Tracking data types
 *
 * These types override the auto-generated bindings to fix type issues
 * caused by Rust's #[serde(flatten)] attribute.
 */

/**
 * A single player position at a frame
 */
export interface PlayerPosition {
  playerId: string
  teamId: string
  x: number
  y: number
}

/**
 * Ball position at a frame
 */
export interface BallPosition {
  x: number
  y: number
  z: number | null
}

/**
 * A single tracking frame with all positions
 */
export interface TrackingFrame {
  frameId: number
  timestamp: number
  players: PlayerPosition[]
  ball: BallPosition | null
  /** Origin partition in DuckDB. CSV/imported data is `csv`; AI sidecar data is `ai` or `ai-raw`. */
  source?: string
}

/**
 * Data gap interval
 */
export interface GapInterval {
  start: number
  end: number
  gap_type: string
}
