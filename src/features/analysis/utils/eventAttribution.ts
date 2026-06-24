import type { TrackingFrame, PlayerPosition } from '@/shared/types'

export type EventType = 'pass' | 'shot' | 'dribble' | 'tackle'

export function findEventInFrame(
  f: TrackingFrame,
  eventKey: string | null,
  playerAttrKeys: string[],
  otherAttrKeys: string[]
): {
  type: EventType
  x: number
  y: number
  teamId: string
  playerId?: string
} | null {
  if (!eventKey) return null
  const frameObj = f as unknown as Record<string, unknown>
  const rawVal = frameObj[eventKey]
  if (!rawVal) return null

  const val = String(rawVal).toLowerCase().trim()
  if (!['pass', 'shot', 'dribble', 'tackle'].includes(val)) return null
  const eventType = val as EventType

  // 2. Identify the player/team performing the event and the coordinates
  let foundPlayer: PlayerPosition | null = null

  // Check keys for player IDs
  for (const key of playerAttrKeys) {
    const valStr = String(frameObj[key]).trim()
    const match = f.players?.find(p => p.playerId === valStr)
    if (match) {
      foundPlayer = match
      break
    }
  }

  if (!foundPlayer) {
    for (const key of otherAttrKeys) {
      const valStr = String(frameObj[key]).trim()
      const match = f.players?.find(p => p.playerId === valStr)
      if (match) {
        foundPlayer = match
        break
      }
    }
  }

  if (foundPlayer) {
    return {
      type: eventType,
      x: foundPlayer.x,
      y: foundPlayer.y,
      teamId: foundPlayer.teamId,
      playerId: foundPlayer.playerId,
    }
  }

  // Fallback to ball position and identify the closest player for the team
  if (f.ball) {
    let closestPlayer: PlayerPosition | null = null
    let minDistance = Infinity

    // Determine target team based on pitch side for shots, or possession team for pass/dribble
    let targetTeam: string | null = null
    if (eventType === 'shot') {
      targetTeam = f.ball.x > 0 ? 'Home' : 'Away'
    } else if (eventType === 'pass' || eventType === 'dribble') {
      const possessionVal = (frameObj.team_possession ||
        frameObj.possession) as string | undefined
      if (possessionVal) {
        const lowerPoss = possessionVal.toLowerCase().trim()
        if (lowerPoss === 'home' || lowerPoss === '0') {
          targetTeam = 'Home'
        } else if (lowerPoss === 'away' || lowerPoss === '1') {
          targetTeam = 'Away'
        }
      }
    }

    if (f.players) {
      for (const p of f.players) {
        // If targetTeam is set, restrict our search to that team
        if (targetTeam && p.teamId !== targetTeam) {
          continue
        }
        const dx = p.x - f.ball.x
        const dy = p.y - f.ball.y
        const dist = dx * dx + dy * dy
        if (dist < minDistance) {
          minDistance = dist
          closestPlayer = p
        }
      }

      // If we restricted to targetTeam but found no players, try searching all players
      if (!closestPlayer && targetTeam) {
        minDistance = Infinity
        for (const p of f.players) {
          const dx = p.x - f.ball.x
          const dy = p.y - f.ball.y
          const dist = dx * dx + dy * dy
          if (dist < minDistance) {
            minDistance = dist
            closestPlayer = p
          }
        }
      }
    }

    return {
      type: eventType,
      x: f.ball.x,
      y: f.ball.y,
      teamId: closestPlayer ? closestPlayer.teamId : targetTeam || 'unknown',
      playerId: closestPlayer?.playerId,
    }
  }

  // Absolute fallback: first player's position
  if (f.players && f.players.length > 0 && f.players[0]) {
    const firstPlayer = f.players[0]
    return {
      type: eventType,
      x: firstPlayer.x,
      y: firstPlayer.y,
      teamId: firstPlayer.teamId,
      playerId: firstPlayer.playerId,
    }
  }

  return {
    type: eventType,
    x: 0,
    y: 0,
    teamId: 'unknown',
  }
}
