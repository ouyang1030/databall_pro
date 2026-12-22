import { useId, useRef } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { filterParts } from '@/features/timeline/utils/filterText'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { choosesAnnotations } from '../utils/eventScope'
import {
  compareConditions,
  conditionText,
  numberedName,
  playerNames,
  playerTeam,
  type Comparison,
  type Player,
} from '../utils/playerComparison'
import type { PlayerConditions } from '../utils/playerScopes'
import { useDataClock } from './useDataClock'
import type { PlayerScopeState } from './useScope'

/** What a comparison is chosen with: the two that begin one, and the head of
 *  the second side. */
type Part = Comparison['kind'] | 'second'

/** The panel in which another condition is being chosen. */
interface Choosing {
  by: 'filter' | 'frames'
  /** The side that stays as it is. */
  first: PlayerConditions
  /** Whether only the annotations' time counted when it opened. */
  annotated: boolean
  /** Where the focus came from. */
  from: Part
}

/** The caller holds it, and ends it with the player or the dataset. */
export interface ComparisonState {
  active: Comparison | null
  choosing: Choosing | null
  /** The two sides of the next one, whose annotations do not count yet. Until
   *  they do, the one shown stays. */
  next?: { first: PlayerConditions; second: PlayerConditions }
}
export const NOT_COMPARED: ComparisonState = { active: null, choosing: null }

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
 * The player shown beside the same one in other conditions, or beside another
 * one. The second side of either is the live one: the project's filter stays
 * the only one.
 */
export function usePlayerComparison(
  scope: PlayerScopeState,
  player: Player | undefined,
  players: Player[],
  { active, choosing, next }: ComparisonState,
  onChange: (next: ComparisonState) => void
) {
  const { t } = useTranslation()
  const id = useId()
  const analysis = useTrackingStore(s => s.providerAnalysis)
  const isMapped = !!useDataClock().toVideo
  const returnTo = useRef<Part[]>([])
  const { live, shared, range } = scope

  /** The same choices, whether they have an effect here or not. */
  const isEqual = (...both: [PlayerConditions, PlayerConditions]) => {
    const [a, b] = both.map(({ filter, annotated, crop }) =>
      JSON.stringify([
        filterParts(filter, t)
          .map(({ key, text }) => key + text)
          .sort(),
        annotated,
        crop,
      ])
    )
    return a === b
  }

  // Between one annotation and the next the filter names none for a moment.
  if (choosing?.annotated && !live.annotated && choosesAnnotations(live.filter))
    range.setAnnotated(true)

  const beside = (first: PlayerConditions, second = live) =>
    compareConditions(first, second, player?.side ?? null, analysis, t)
  // A choice shows at once, but replaces the last one when its panel closes.
  const shown: Comparison | null =
    choosing && !beside(choosing.first).isSame
      ? { kind: 'periods', first: choosing.first }
      : active

  const sides = ((): [ComparedSide, ComparedSide] | null => {
    if (!player || !shown) return null
    if (shown.kind === 'periods') {
      const { isSame, names } = beside(shown.first)
      const side = (conditions: PlayerConditions, name: string) => ({
        player,
        conditions,
        name,
        label: name,
        title: conditionText(conditions, analysis, t),
      })
      return isSame ? null : [side(shown.first, names[0]), side(live, names[1])]
    }
    const peer = players.find(p => p.key === shown.peer)
    if (!peer) return null
    const teamOf = (of: Player) => playerTeam(of, analysis, t)
    const names = playerNames(player, peer, teamOf)
    const side = (of: Player, name: string) => ({
      player: of,
      conditions: live,
      name,
      label: numberedName(of),
      team: teamOf(of),
    })
    return [side(player, names[0]), side(peer, names[1])]
  })()

  /** The conditions that still need others beside them. */
  const alone =
    choosing?.by === 'filter'
      ? choosing.first
      : active?.kind === 'periods'
        ? active.first
        : null
  /** Annotations are chosen beside these, but do not count yet. */
  const isUnticked = (first: PlayerConditions) =>
    isMapped &&
    !live.annotated &&
    choosesAnnotations(live.filter) &&
    beside(first).isSame &&
    !isEqual(first, live)
  // Other conditions than those chosen begin nothing.
  const waiting = next && isEqual(next.second, live) ? next.first : alone
  const hint = () => {
    if (player?.isAmbiguous) return t('analysis.compare.conflict')
    if (waiting && isUnticked(waiting))
      return t('analysis.compare.tick', {
        option: t('analysis.explorer.annotated'),
      })
    return alone && beside(alone).isSame
      ? t('analysis.compare.choose')
      : undefined
  }

  const idOf = (part: Part) => `${id}-${part}`
  /** Focuses the first of these on the screen, and says whether one is. */
  const focus = (...parts: Part[]) =>
    parts.some(part => {
      const element = document.getElementById(idOf(part))
      element?.focus()
      return !!element
    })
  const compare = (to: Comparison | null) =>
    onChange(to ? { active: to, choosing: null } : NOT_COMPARED)
  const finish = () => {
    if (!choosing) return
    const { first, from } = choosing
    const isNew = !beside(first).isSame
    returnTo.current = isNew ? ['second', from] : [from]
    if (isNew || (!active && isUnticked(first)))
      compare({ kind: 'periods', first })
    else if (isUnticked(first))
      onChange({ active, choosing: null, next: { first, second: live } })
    else compare(active)
  }
  const halves = { ...live, filter: { ...live.filter, time: 'fh' as const } }

  return {
    scope,
    player,
    players,
    /** Also while nothing sets the sides apart yet. */
    kind: shown?.kind,
    sides,
    hint: hint(),
    /** Whether it compares the halves, all else being the same. */
    isHalves:
      shown?.kind === 'periods' &&
      live.filter.time === 'sh' &&
      beside(shown.first, halves).isSame,
    /** Counting the annotations' time begins the comparison waiting for it. */
    range: {
      ...range,
      setAnnotated: (on: boolean) => {
        range.setAnnotated(on)
        if (on && waiting && isUnticked(waiting))
          compare({ kind: 'periods', first: waiting })
      },
    },
    /** The live conditions in words. */
    conditions: conditionText(live, analysis, t),
    idOf,
    focus,
    /** Keeps these conditions, the live ones unless others are given, and
     *  opens the panel to choose what to set beside them. */
    choose: (by: Choosing['by'], from: Part, first: PlayerConditions = live) =>
      onChange({
        active,
        choosing: { by, first, annotated: live.annotated, from },
      }),
    /** For the panel: it opens from here as well as by its own button. */
    panel: (by: Choosing['by']) => ({
      forceOpen: choosing?.by === by,
      onClose: finish,
      onCloseAutoFocus: (event: Event) => {
        const parts = returnTo.current
        returnTo.current = []
        if (focus(...parts)) event.preventDefault()
      },
    }),
    compareHalves: () => {
      compare({ kind: 'periods', first: halves })
      shared.change({ ...live.filter, time: 'sh' })
    },
    comparePlayer: (peer: string) => compare({ kind: 'players', peer }),
    /** Leaves the player and the live conditions. */
    end: () => {
      flushSync(() => compare(null))
      if (active) focus(active.kind)
    },
  }
}
export type PlayerComparison = ReturnType<typeof usePlayerComparison>
