import { useEffect, useState } from 'react'
import type { TFunction } from 'i18next'
import { commands } from '@/lib/tauri-bindings'
import type {
  PlayerAnalysis,
  PlayerAnalysisRequest,
  PlayerScope,
  Region,
} from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import type { Player } from '../utils/playerComparison'
import { playerScopes, type PlayerConditions } from '../utils/playerScopes'
import { tenthsLabel, type Moment } from '../utils/stats'
import { useDataClock } from './useDataClock'
import type { PlayerScopeState } from './useScope'

/** The answer to one question. Those to earlier ones are left out. */
function useAnswer(
  project: string | null,
  request: PlayerAnalysisRequest | null
) {
  const [answer, setAnswer] = useState<{
    key: string
    /** What the position maps are of. */
    maps?: string
    data?: PlayerAnalysis
    error?: string
  }>()
  // Only what the query needs triggers it. Units, review and smoothing are
  // the view's own.
  const key = request && JSON.stringify(request)
  const maps =
    request && JSON.stringify([project, { ...request, regions: null }])
  useEffect(() => {
    if (!project || !key || !maps) return
    let active = true
    void commands
      .analyzePlayer(project, JSON.parse(key) as PlayerAnalysisRequest)
      .then(result => {
        if (active)
          setAnswer(
            result.status === 'ok'
              ? { key, maps, data: result.data }
              : { key, error: result.error.message }
          )
      })
      .catch((e: unknown) => {
        if (active) setAnswer({ key, error: String(e) })
      })
    return () => {
      active = false
    }
  }, [key, maps, project])

  const result = answer?.key === key ? answer : undefined
  // Where the player was. Other regions leave it as it is.
  const kept = answer?.maps === maps ? answer?.data : undefined
  return {
    /** Changes with every question asked. */
    key,
    data: result?.data,
    grids: kept?.rows.map(({ grid }) => grid) ?? [],
    datasetId: kept?.datasetId,
    error: result?.error,
  }
}

/** Whose data, in which time. */
interface Subject {
  player: Pick<Player, 'playerId' | 'side'>
  conditions: PlayerConditions
}

/**
 * The analysis of a player, beside that of the same one in other conditions
 * or of another player. Each side holds its whole time and, without regions,
 * the phases in it.
 */
export function usePlayerAnalysis(
  { project, confirmCsv }: PlayerScopeState,
  regions: Region[] | null,
  first: Subject,
  second?: Subject
) {
  const annotations = useAnnotationStore(s => s.annotations).filter(
    a => a.projectId === project
  )
  const extent = useTrackingStore(s => s.extent)
  const clock = useDataClock()

  const timeOf = ({ player: { side }, conditions }: Subject) => ({
    /** The conditions name the other team. */
    isOther: !!conditions.filter.team && conditions.filter.team !== side,
    ...playerScopes(
      conditions,
      side,
      annotations,
      clock.at,
      clock.starts,
      extent ? [extent.startTimestamp, extent.endTimestamp] : [0, 0]
    ),
  })
  const a = timeOf(first)
  const b = second && timeOf(second)
  // One player's two sides are one question, two players' are two.
  const isOne = second?.player.playerId === first.player.playerId
  const requestOf = (
    { player: { playerId } }: Subject,
    ...of: (typeof a)[]
  ): PlayerAnalysisRequest => ({
    playerId,
    confirmCsv,
    regions,
    scopes: [
      ...of.map(({ union }) => union),
      ...(regions ? [] : of.flatMap(({ rows }) => rows.map(p => p.ranges))),
    ].map(ranges => ranges.map(([from, to]) => [from * 1000, to * 1000])),
  })
  const own = useAnswer(
    project,
    b && isOne ? requestOf(first, a, b) : requestOf(first, a)
  )
  const peer = useAnswer(
    project,
    second && b && !isOne ? requestOf(second, b) : null
  )

  /** `at` is its place among the sides of its question, whose phases follow
   *  them from `next` on. */
  const sideOf = (
    { isOther, union, rows, overlap, skipped }: typeof a,
    { key, data, grids, error }: typeof own,
    at: number,
    next: number
  ) => ({
    key,
    data,
    error,
    isOther,
    /** The conditions leave no time. */
    isEmpty: union.length === 0,
    overlap,
    skipped,
    whole: data?.rows[at],
    grid: grids[at],
    phases: rows.map(({ source, name }, i) => ({
      source,
      name,
      of: data?.rows[next + i],
    })),
  })
  return {
    first: sideOf(a, own, 0, b && isOne ? 2 : 1),
    second:
      b &&
      (isOne ? sideOf(b, own, 1, 2 + a.rows.length) : sideOf(b, peer, 0, 1)),
    /** What the difference of the two needs. */
    isSameData: isOne || own.datasetId === peer.datasetId,
    /** By annotations, each player has the time of the own team. */
    isOwnTime:
      !!b &&
      !isOne &&
      !a.isOther &&
      !b.isOther &&
      JSON.stringify(a.union) !== JSON.stringify(b.union),
    clock,
    extent,
  }
}
export type AnalyzedSide = ReturnType<typeof usePlayerAnalysis>['first']

/** Why a side holds nothing, where the conditions or the data say so. */
export function emptyReason(
  { isOther, isEmpty, whole }: AnalyzedSide,
  t: TFunction
): string | undefined {
  if (isOther) return t('analysis.scope.notInTeam')
  if (isEmpty) return t('analysis.scope.empty')
  if (whole && !whole.seconds) return t('analysis.player.noTracking')
  return undefined
}

/** The tracked stretches behind a row, at their video time where known. */
export function clipMoments(
  clips: PlayerScope['clips'],
  toVideo: ((time: number) => number) | null,
  more: (clip: PlayerScope['clips'][number]) => string = () => ''
): Moment[] {
  return clips.map(clip => {
    const [start, end] = [clip.startMs / 1000, clip.endMs / 1000]
    return {
      start: toVideo ? toVideo(start) : NaN,
      end: toVideo ? toVideo(end) : NaN,
      clock: tenthsLabel(toVideo ? toVideo(start) : start),
      caption: `${(end - start).toFixed(1)} s, ${clip.metres.toFixed(1)} m${more(clip)}`,
    }
  })
}
