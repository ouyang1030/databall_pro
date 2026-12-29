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

/** The rows that a question has, loaded once it is asked. */
function useRows<T>(
  project: string | null,
  /** Null while nothing is wanted. */
  key: string | null,
  /** From outside of the component, so that only the key asks again. */
  load: (project: string, key: string) => Promise<T[]>
) {
  const [answer, setAnswer] = useState<{
    key: string
    rows: T[]
    error?: string
  }>()
  const isMissing = answer?.key !== key

  useEffect(() => {
    if (!project || key === null || !isMissing) return
    let active = true
    load(project, key)
      .then(rows => {
        if (active) setAnswer({ key, rows })
      })
      .catch((error: unknown) => {
        if (active) setAnswer({ key, rows: [], error: messageOf(error) })
      })
    return () => {
      active = false
    }
  }, [key, project, isMissing, load])

  return isMissing ? undefined : answer
}

type Range = [number, number]

/** The chosen time of the match in milliseconds, without the annotations: null
 *  for all of it, undefined for none. */
function continuousTime(
  live: PlayerScopeState['live'],
  clock: ReturnType<typeof useDataClock>
): Range | null | undefined {
  const ranges = playerRanges(
    {
      ...live,
      annotated: false,
      filter: { ...live.filter, team: undefined },
    },
    null,
    [],
    clock
  )
  const range = ranges?.[0]
  // Whole, as in the data: a rounding error would cost the last ten seconds.
  const ms = (time: number) => Math.round(time * 1000)
  return ranges === null ? null : range && [ms(range[0]), ms(range[1])]
}

async function loadPassages(project: string, key: string) {
  const { range } = JSON.parse(key) as { range?: Range | null }
  if (range === undefined) return []
  const result = await commands.computePeakPassages(project, range)
  if (result.status === 'error') throw new Error(result.error.message)
  return result.data
}

/** Every player's most demanding passages in the chosen time of the match,
 *  loaded once they are wanted. Annotations do not limit them. */
export function usePassages(
  { project, live }: PlayerScopeState,
  isWanted: boolean
) {
  const range = continuousTime(live, useDataClock())
  return useRows(
    project,
    isWanted ? JSON.stringify({ range }) : null,
    loadPassages
  )
}

async function loadZones(project: string, key: string) {
  const { playerId, teamId, range } = JSON.parse(key) as {
    playerId: string
    teamId: string
    range?: Range | null
  }
  if (range === undefined) return []
  const result = await commands.computeZoneTimeline(
    project,
    playerId,
    teamId,
    range
  )
  if (result.status === 'error') throw new Error(result.error.message)
  return result.data
}

/** One player's distance by speed zone over the chosen time of the match.
 *  Annotations do not limit it. */
export function useZoneTimeline(
  { project, live }: PlayerScopeState,
  player: Pick<PlayerPhysicalMetrics, 'playerId' | 'teamId'> | undefined
) {
  const range = continuousTime(live, useDataClock())
  return useRows(
    project,
    player
      ? JSON.stringify({
          playerId: player.playerId,
          teamId: player.teamId,
          range,
        })
      : null,
    loadZones
  )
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
