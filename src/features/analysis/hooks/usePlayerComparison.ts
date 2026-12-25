import { useTranslation } from 'react-i18next'
import {
  codeOptions,
  isOffered,
  type CodeNode,
} from '@/features/timeline/utils/timelineFilter'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import {
  compareConditions,
  conditionText,
  isSamePeriod,
  livePeriod,
  numberedName,
  periodConditions,
  playerNames,
  playerTeam,
  replaced,
  usualPeriods,
  type Period,
  type Player,
} from '../utils/playerComparison'
import type { PlayerConditions } from '../utils/playerScopes'
import { useDataClock } from './useDataClock'
import type { PlayerScopeState } from './useScope'

/** One player in two periods, or two players in one. */
export type ComparisonKind = 'periods' | 'players'

/** The caller holds it, and drops it with the dataset. What was not chosen yet
 *  follows the project's filter; what was is there again the next time. */
export interface ComparisonState {
  kind: ComparisonKind | null
  periods?: [Period, Period]
  /** The period of both players. */
  common?: Period
  /** The second player, by key. */
  peer?: string
}
export const NOT_COMPARED: ComparisonState = { kind: null }

export interface ComparedSide {
  player: Player
  conditions: PlayerConditions
  /** What the side is headed. */
  label: string
  /** Above the label, where the sides are two players. */
  team?: string
  /** Short, and never the other side's. */
  name: string
  /** All the conditions, where the label holds only what is different. */
  title?: string
}

/**
 * The player shown beside the same one in another period, or beside another
 * one in the same period. The periods are the comparison's own: it begins with
 * the project's filter and never changes it.
 */
export function usePlayerComparison(
  scope: PlayerScopeState,
  player: Player | undefined,
  players: Player[],
  state: ComparisonState,
  /** The first player is chosen here too. */
  onChange: (next: ComparisonState, player: string) => void
) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(s => s.providerAnalysis)
  const annotations = useAnnotationStore(s => s.annotations)
  const isMapped = !!useDataClock().toVideo
  const { live, shared, project } = scope

  const others = players.filter(p => p.key !== player?.key && !p.isAmbiguous)
  const chosenPeer = others.find(p => p.key === state.peer)
  // Until another one is chosen, a team-mate.
  const peer =
    chosenPeer ?? others.find(p => p.teamId === player?.teamId) ?? others[0]

  // Only annotations that take time, of the teams compared.
  const sidesShown = [player, state.kind === 'players' ? peer : undefined].map(
    p => p?.side
  )
  const codes: CodeNode[] = isMapped
    ? codeOptions(
        annotations.filter(
          a =>
            a.projectId === project &&
            a.endFrame !== null &&
            a.endFrame > a.startFrame &&
            isOffered(a, live.sources, undefined) &&
            (a.team === null || sidesShown.includes(a.team))
        ),
        []
      )
    : []

  const current = livePeriod(live)
  const isSame = (a: Period, b: Period) => isSamePeriod(a, b, live, t)
  const usual = usualPeriods(current, shared.options.times, codes)
  // A change of the project's filter can make two that go by it the same.
  const periods =
    state.periods && !isSame(...state.periods) ? state.periods : usual
  const common = state.common ?? current

  const conflict = player?.isAmbiguous
    ? t('analysis.compare.conflict')
    : undefined
  /** Why there is no such comparison. */
  const unavailable = {
    periods:
      conflict ?? (periods ? undefined : t('analysis.compare.noPeriods')),
    players: conflict ?? (peer ? undefined : t('analysis.compare.nobody')),
  }
  const kind = state.kind && !unavailable[state.kind] ? state.kind : null

  const sides = ((): [ComparedSide, ComparedSide] | null => {
    if (!player) return null
    if (kind === 'periods' && periods) {
      const [a, b] = periods.map(period => periodConditions(period, live)) as [
        PlayerConditions,
        PlayerConditions,
      ]
      const { names } = compareConditions(a, b, player.side, analysis, t)
      const side = (conditions: PlayerConditions, name: string) => ({
        player,
        conditions,
        name,
        label: name,
        title: conditionText(conditions, analysis, t),
      })
      return [side(a, names[0]), side(b, names[1])]
    }
    if (kind === 'players' && peer) {
      const teamOf = (of: Player) => playerTeam(of, analysis, t)
      const names = playerNames(player, peer, teamOf)
      const side = (of: Player, name: string) => ({
        player: of,
        conditions: periodConditions(common, live),
        name,
        label: numberedName(of),
        team: teamOf(of),
      })
      return [side(player, names[0]), side(peer, names[1])]
    }
    return null
  })()

  const change = (next: Partial<ComparisonState>, key = player?.key) => {
    if (key !== undefined) onChange({ ...state, ...next }, key)
  }
  return {
    scope,
    players,
    hasPlayer: !!player,
    kind,
    sides,
    unavailable,
    /** The periods shown, of which there is one for two players. */
    periods: kind === 'players' ? [common] : (periods ?? []),
    /** What a period can be limited to. */
    codes,
    /** The annotations of the project's filter, where one code cannot say it. */
    hasFilter: current.only === 'filter',
    /** The second player is only a proposal so far. */
    isProposed: !chosenPeer,
    setKind: (next: ComparisonKind | null) => change({ kind: next }),
    setPeriod: (at: 0 | 1, period: Period) => {
      if (kind === 'players') change({ common: period })
      else if (periods)
        change({ periods: replaced(periods, at, period, isSame) })
    },
    setPlayer: (at: 0 | 1, key: string) => {
      // The next player is compared in the periods shown.
      if (kind !== 'players' || !player || !peer)
        return change(periods ? { periods } : {}, key)
      const [first, second] = replaced([player.key, peer.key], at, key)
      change({ peer: second }, first)
    },
  }
}
export type PlayerComparison = ReturnType<typeof usePlayerComparison>
