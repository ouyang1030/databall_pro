/**
 * Tracking data types
 *
 * These types override the auto-generated bindings to fix type issues
 * caused by Rust's #[serde(flatten)] attribute.
 */

/**
 * Which side of the match a team plays.
 *
 * Resolved once in Rust from the provider roster (`provider_teams.side`) and
 * carried on the wire, so nothing here re-derives it from a team id string.
 */
export type TeamSide = 'home' | 'away'

/**
 * A single player position at a frame
 */
export interface PlayerPosition {
  playerId: string
  teamId: string
  /** `null` when the dataset never attributed this player to a side. */
  side: TeamSide | null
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
