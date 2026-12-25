import { useEffect, useState } from 'react'
import { commands } from '@/lib/tauri-bindings'
import type {
  PlayerPhysicalMetrics,
  TeamDistanceTimeSeries,
  TeamSide,
} from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { playerRanges } from '../utils/playerScopes'
import { useDataClock } from './useDataClock'
import type { PlayerScopeState } from './useScope'

/** A query, and whose rows of its answer count; without a side everybody's. */
interface Part {
  side?: TeamSide | null
  ranges: [number, number][] | null
}

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

/** Every player's metrics in the chosen time, loaded once they are wanted. */
export function usePhysicalMetrics(
  { project, live }: PlayerScopeState,
  isWanted: boolean
) {
  const annotations = useAnnotationStore(s => s.annotations).filter(
    a => a.projectId === project
  )
  const players = useTrackingStore(s => s.trackedPlayers)
  const clock = useDataClock()
  const [answer, setAnswer] = useState<{
    key: string
    players: PlayerPhysicalMetrics[]
    error?: string
  }>()

  const { team } = live.filter
  const conditions = { ...live, filter: { ...live.filter, team: undefined } }
  const rangesOf = (side: TeamSide | null): Part['ranges'] =>
    playerRanges(conditions, side, annotations, clock)?.map(([from, to]) => [
      from * 1000,
      to * 1000,
    ]) ?? null
  // Annotations with a team give each team its own time.
  const parts: Part[] = live.annotated
    ? [...new Set(players.map(p => p.side))]
        .filter(side => !team || side === team)
        .map(side => ({ side, ranges: rangesOf(side) }))
    : [{ ranges: rangesOf(null) }]
  const key = JSON.stringify(parts)
  const isMissing = isWanted && answer?.key !== key

  useEffect(() => {
    if (!project || !isMissing) return
    let active = true
    const load = async ({ side, ranges }: Part) => {
      if (ranges?.length === 0) return []
      const result = await commands.computePhysicalMetrics(project, ranges)
      if (result.status === 'error') throw new Error(result.error.message)
      return side === undefined
        ? result.data
        : result.data.filter(m => m.side === side)
    }
    Promise.all((JSON.parse(key) as Part[]).map(load))
      .then(loaded => {
        if (active) setAnswer({ key, players: loaded.flat() })
      })
      .catch((error: unknown) => {
        if (active) setAnswer({ key, players: [], error: messageOf(error) })
      })
    return () => {
      active = false
    }
  }, [key, project, isMissing])

  return answer?.key === key ? answer : undefined
}

/** Each team's distance minute by minute, loaded once it is wanted. */
export function useTeamDistances(project: string | null, isWanted: boolean) {
  const [answer, setAnswer] = useState<{
    points: TeamDistanceTimeSeries[]
    error?: string
  }>()
  const isMissing = isWanted && !answer
  useEffect(() => {
    if (!project || !isMissing) return
    let active = true
    commands
      .computeTeamDistanceTimeline(project)
      .then(result => {
        if (active)
          setAnswer(
            result.status === 'ok'
              ? { points: result.data }
              : { points: [], error: result.error.message }
          )
      })
      .catch((error: unknown) => {
        if (active) setAnswer({ points: [], error: messageOf(error) })
      })
    return () => {
      active = false
    }
  }, [project, isMissing])
  return answer
}
