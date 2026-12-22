import { useEffect, useState } from 'react'
import { commands } from '@/lib/tauri-bindings'
import type {
  PlayerAnalysis,
  PlayerAnalysisRequest,
  PlayerScope,
  Region,
  TeamSide,
} from '@/lib/bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { playerScopes, type PlayerConditions } from '../utils/playerScopes'
import { tenthsLabel, type Moment } from '../utils/stats'
import { useDataClock } from './useDataClock'
import type { PlayerScopeState } from './useScope'

/**
 * One player's analysis under the live conditions and, first, those compared
 * with. Without regions the rows of the live side's phases follow.
 */
export function usePlayerAnalysis(
  { project, live, comparison: { pin }, confirmCsv }: PlayerScopeState,
  playerId: string,
  side: TeamSide | null,
  regions: Region[] | null
) {
  const annotations = useAnnotationStore(s => s.annotations).filter(
    a => a.projectId === project
  )
  const extent = useTrackingStore(s => s.extent)
  const clock = useDataClock()
  const [answer, setAnswer] = useState<{
    key: string
    /** What the position maps are of. */
    maps?: string
    data?: PlayerAnalysis
    error?: string
  }>()

  const sides = (pin ? [pin, live] : [live]).map(
    (conditions: PlayerConditions) => ({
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
  )
  const phases = regions ? [] : (sides.at(-1)?.rows ?? [])
  const request: PlayerAnalysisRequest = {
    playerId,
    confirmCsv,
    regions,
    scopes: [
      ...sides.map(({ union }) => union),
      ...phases.map(p => p.ranges),
    ].map(ranges => ranges.map(([from, to]) => [from * 1000, to * 1000])),
  }
  // Only what the query needs triggers it. Units, review and smoothing are
  // the view's own.
  const key = JSON.stringify(request)
  const maps = JSON.stringify([project, { ...request, regions: null }])
  useEffect(() => {
    if (!project) return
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
  return {
    /** Changes with every question asked. */
    key,
    data: result?.data,
    /** Where the player was. Other regions leave it as it is. */
    grids:
      answer?.maps === maps
        ? (answer.data?.rows.map(({ grid }) => grid) ?? [])
        : [],
    error: result?.error,
    sides,
    phases,
    clock,
    extent,
  }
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
