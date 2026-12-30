import type {
  TrackingFrame,
  PlayerPosition,
  BallPosition,
} from '@/shared/types'

export interface InterpolationOptions {
  smoothing?: boolean
  playerWindow?: number // seconds, default 0.2
  ballWindow?: number // seconds, default 0.3
}

/**
 * Linear interpolation between two values
 */
function lerp(start: number, end: number, alpha: number): number {
  return start + (end - start) * alpha
}

/**
 * Linear interpolation for a single player's position
 */
function lerpPlayer(
  p1: PlayerPosition,
  p2: PlayerPosition,
  alpha: number
): PlayerPosition {
  return {
    ...p1, // Copy ID, team, etc.
    x: lerp(p1.x, p2.x, alpha),
    y: lerp(p1.y, p2.y, alpha),
  }
}

/**
 * Linear interpolation for ball position
 */
function lerpBall(
  b1: BallPosition,
  b2: BallPosition,
  alpha: number
): BallPosition {
  return {
    x: lerp(b1.x, b2.x, alpha),
    y: lerp(b1.y, b2.y, alpha),
    z: b1.z !== null && b2.z !== null ? lerp(b1.z, b2.z, alpha) : b1.z,
  }
}

export type InterpolatedPlayer = PlayerPosition & { isGhost?: boolean }
export type InterpolatedFrame = Omit<TrackingFrame, 'players'> & {
  players: InterpolatedPlayer[]
}

/**
 * Whether the frame is stored rotated 180° against the source, which happens in
 * the periods where the home team attacked the other way.
 */
export function isSourceRotated(frame: TrackingFrame): boolean {
  return frame.source_rotated === 'true'
}

/**
 * The frame with its positions turned the way `reference` is stored. At a
 * period's edge neighbouring frames can be stored 180° apart, and averaging
 * them as they are pulls every player through the centre spot.
 */
function alignRotation(
  frame: TrackingFrame,
  reference: TrackingFrame
): TrackingFrame {
  if (isSourceRotated(frame) === isSourceRotated(reference)) return frame
  return {
    ...frame,
    players: frame.players.map(p => ({ ...p, x: -p.x, y: -p.y })),
    ball: frame.ball && { ...frame.ball, x: -frame.ball.x, y: -frame.ball.y },
  }
}

// Cast helper
const castFrame = (f: TrackingFrame): InterpolatedFrame =>
  f as unknown as InterpolatedFrame

/**
 * Standard Linear Interpolation
 */
function getLinearFrame(
  frames: TrackingFrame[],
  targetTime: number
): InterpolatedFrame | null {
  if (frames.length === 0) return null

  // Binary Search
  let low = 0
  let high = frames.length - 1
  let idx = -1

  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const frame = frames[mid]
    if (frame && frame.timestamp <= targetTime) {
      idx = mid
      low = mid + 1
    } else {
      high = mid - 1
    }
  }

  const firstFrame = frames[0]
  const lastFrame = frames[frames.length - 1]

  if (idx === -1) return firstFrame ? castFrame(firstFrame) : null
  if (idx >= frames.length - 1) return lastFrame ? castFrame(lastFrame) : null

  let frameA = frames[idx]
  let frameB = frames[idx + 1]

  if (!frameA || !frameB) return null

  const totalDuration = frameB.timestamp - frameA.timestamp
  if (totalDuration <= 0.001) return castFrame(frameA)

  // Gap Handling
  if (totalDuration > 0.5) return null // Macro Gap
  if (totalDuration > 0.15) {
    // Minor Gap / Ghost
    return {
      ...frameA,
      timestamp: targetTime,
      players: frameA.players.map(p => ({ ...p, isGhost: true })),
    }
  }

  const alpha = (targetTime - frameA.timestamp) / totalDuration

  // Frame-level categorical attributes (team_possession, ball_status,
  // period_id, …) come from the nearest source frame. These are flattened
  // top-level keys and must NOT be interpolated — dropping them breaks
  // possession-based logic (marking, dead-ball fade) downstream.
  const nearest = alpha < 0.5 ? frameA : frameB
  frameA = alignRotation(frameA, nearest)
  frameB = alignRotation(frameB, nearest)

  // Interpolate over the UNION of both frames' players, not just the ones
  // frame A and frame B agree on. Keeping only the intersection meant a single
  // dropped sample removed a player for the whole inter-frame interval: a
  // flicker on the pitch view, and — worse — a silently short squad for every
  // per-frame calculation downstream (Voronoi areas, formation assignment,
  // marking). A player seen in only one of the two frames holds that frame's
  // position and is flagged `isGhost`, which the canvas already renders at
  // reduced opacity.
  const interpolatedPlayers: InterpolatedPlayer[] = []

  const mapB = new Map<string, PlayerPosition>()
  frameB.players.forEach(p => mapB.set(`${p.teamId}_${p.playerId}`, p))

  const seen = new Set<string>()
  frameA.players.forEach(pA => {
    const key = `${pA.teamId}_${pA.playerId}`
    seen.add(key)
    const pB = mapB.get(key)
    interpolatedPlayers.push(
      pB ? lerpPlayer(pA, pB, alpha) : { ...pA, isGhost: true }
    )
  })
  frameB.players.forEach(pB => {
    const key = `${pB.teamId}_${pB.playerId}`
    if (!seen.has(key)) {
      interpolatedPlayers.push({ ...pB, isGhost: true })
    }
  })

  let interpolatedBall: BallPosition | null = null
  if (frameA.ball && frameB.ball) {
    interpolatedBall = lerpBall(frameA.ball, frameB.ball, alpha)
  } else if (frameA.ball && alpha < 0.5) {
    interpolatedBall = frameA.ball
  }

  return {
    ...nearest,
    frameId: frameA.frameId,
    timestamp: targetTime,
    players: interpolatedPlayers,
    ball: interpolatedBall,
  }
}

/**
 * Kernel Regression Smoothing
 */
function getSmoothedFrame(
  frames: TrackingFrame[],
  targetTime: number,
  options: InterpolationOptions
): InterpolatedFrame | null {
  if (frames.length === 0) return null

  // Config
  const playerWindow = options.playerWindow ?? 0.2
  const ballWindow = options.ballWindow ?? 0.3

  const maxWindow = Math.max(playerWindow, ballWindow)

  let startIndex = 0
  let endIndex = frames.length - 1

  // Binary search for start of window
  let low = 0
  let high = frames.length - 1
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const midFrame = frames[mid]
    if (midFrame && midFrame.timestamp < targetTime - maxWindow) {
      low = mid + 1
    } else {
      startIndex = mid
      high = mid - 1
    }
  }

  // Binary search for end of window
  low = startIndex
  high = frames.length - 1
  while (low <= high) {
    const mid = Math.floor((low + high) / 2)
    const midFrame = frames[mid]
    if (midFrame && midFrame.timestamp > targetTime + maxWindow) {
      high = mid - 1
    } else {
      endIndex = mid
      low = mid + 1
    }
  }

  const windowFrames = frames.slice(startIndex, endIndex + 1)
  if (windowFrames.length === 0) return null

  // Ensure we check for gaps. If the closest frames are too far, return null.
  // Find closest frame to targetTime
  let closestDist = Infinity
  let closestFrame: TrackingFrame | null = null
  for (const f of windowFrames) {
    const d = Math.abs(f.timestamp - targetTime)
    if (d < closestDist) {
      closestDist = d
      closestFrame = f
    }
  }

  if (!closestFrame) return null

  // No frame within twice the widest window: treat it as no data.
  if (closestDist > maxWindow * 2) {
    return null
  }

  // Helper for Kernel Weight
  const getWeight = (t: number, t0: number, sigma: number) => {
    const d = t - t0
    return Math.exp(-(d * d) / (2 * sigma * sigma))
  }

  // --- Smooth Players ---
  const playerSigma = playerWindow / 3
  const playerMap = new Map<
    string,
    { x: number; y: number; w: number; base: PlayerPosition }
  >()

  // --- Smooth Ball ---
  // `ballSumZ` carries its own weight: height is optional per sample, and
  // dividing it by the position weight pulled the ball towards the ground in
  // proportion to how many samples in the window had no height at all (a ball
  // at 5 m reported as 1.7 m with two of three samples missing z, and an
  // all-missing window reported 0 — on the ground — instead of unknown).
  const ballSigma = ballWindow / 2
  let ballSumX = 0,
    ballSumY = 0,
    ballSumZ = 0,
    ballWeight = 0,
    ballZWeight = 0,
    ballBase: BallPosition | null = null

  // Iterate over frames in window
  for (const windowFrame of windowFrames) {
    const f = alignRotation(windowFrame, closestFrame)
    const dist = Math.abs(f.timestamp - targetTime)

    if (dist <= playerWindow) {
      const w = getWeight(f.timestamp, targetTime, playerSigma)
      for (const p of f.players) {
        const key = `${p.teamId}_${p.playerId}`
        // `base` is the first sample; only x and y are averaged.
        const entry = playerMap.get(key) || { x: 0, y: 0, w: 0, base: p }
        entry.x += p.x * w
        entry.y += p.y * w
        entry.w += w
        playerMap.set(key, entry)
      }
    }

    if (f.ball && dist <= ballWindow) {
      const w = getWeight(f.timestamp, targetTime, ballSigma)
      ballSumX += f.ball.x * w
      ballSumY += f.ball.y * w
      if (f.ball.z != null) {
        ballSumZ += f.ball.z * w
        ballZWeight += w
      }
      ballWeight += w
      if (!ballBase) ballBase = f.ball // Take first available as base structure
    }
  }

  // Construct Result
  const smoothedPlayers: InterpolatedPlayer[] = []
  for (const [_key, entry] of playerMap.entries()) {
    if (entry.w > 0.0001) {
      // Avoid div by zero / negligible contribution
      smoothedPlayers.push({
        ...entry.base,
        x: entry.x / entry.w,
        y: entry.y / entry.w,
      })
    }
  }

  let smoothedBall: BallPosition | null = null
  if (ballWeight > 0.0001 && ballBase) {
    smoothedBall = {
      x: ballSumX / ballWeight,
      y: ballSumY / ballWeight,
      // Null, not 0: "we do not know the height" and "the ball is on the
      // ground" are different claims, and z is optional for a reason.
      z: ballZWeight > 0.0001 ? ballSumZ / ballZWeight : null,
    }
  }

  // Carry frame-level categorical attributes (team_possession, ball_status,
  // period_id, …) from the closest source frame. Spreading closestFrame first
  // preserves the flattened top-level keys; positions/timestamp are overridden
  // below. Without this, possession-based logic downstream (marking team
  // detection, dead-ball fade) silently loses its input.
  return {
    ...closestFrame,
    frameId: closestFrame.frameId, // Best approximation
    timestamp: targetTime,
    players: smoothedPlayers,
    ball: smoothedBall,
  } as unknown as InterpolatedFrame
}

/**
 * Main Interpolation Entry Point
 */
export function getInterpolatedFrame(
  frames: TrackingFrame[],
  targetTime: number,
  options?: InterpolationOptions
): InterpolatedFrame | null {
  if (options?.smoothing) {
    return getSmoothedFrame(frames, targetTime, options)
  }
  return getLinearFrame(frames, targetTime)
}
