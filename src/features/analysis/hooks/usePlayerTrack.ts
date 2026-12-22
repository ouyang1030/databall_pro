import { useEffect, useState } from 'react'
import { commands, type TrackedPlayerPoint } from '@/shared/types'
import { logger } from '@/lib/logger'

/** A player's whole track, straight from the database; undefined meanwhile. */
export function usePlayerTrack(
  project: string | null,
  teamId: string | undefined,
  playerId: string | undefined
) {
  const key = JSON.stringify([project, teamId, playerId])
  const [answer, setAnswer] = useState<{
    key: string
    points: TrackedPlayerPoint[]
    error?: string
  }>()
  useEffect(() => {
    if (!project || !teamId || !playerId) return
    let active = true
    const fail = (message: string) => {
      if (!active) return
      setAnswer({ key, points: [], error: message })
      logger.error('Failed to load player track', { error: message })
    }
    commands
      .loadPlayerTrack(project, teamId, playerId)
      .then(result => {
        if (result.status === 'error') fail(result.error.message)
        else if (active) setAnswer({ key, points: result.data })
      })
      .catch((error: unknown) => fail(String(error)))
    return () => {
      active = false
    }
  }, [key, project, teamId, playerId])
  return answer?.key === key ? answer : undefined
}
