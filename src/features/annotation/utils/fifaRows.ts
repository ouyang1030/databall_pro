import type {
  FifaRowKind,
  ProviderAnalysisPlayer,
  TeamSide,
} from '@/lib/bindings'

/** The coder of the annotations a FIFA coded timeline was imported as. */
export const FIFA_CODER_ID = 'FIFA'

/** FIFA's phases with the ball, then without it. */
export const FIFA_PHASES_IN_POSSESSION = [
  'BUILD UP',
  'PROGRESSION',
  'FINAL THIRD',
  'COUNTER ATTACK',
  'ATTACKING TRANSITION',
]
export const FIFA_PHASES_OUT_OF_POSSESSION = [
  'PRESS',
  'BLOCK',
  'COUNTER PRESS',
  'DEFENSIVE TRANSITION',
  'RECOVERY',
]
/** The phases a FIFA phase row names after its team code. */
const PHASES = [...FIFA_PHASES_IN_POSSESSION, ...FIFA_PHASES_OUT_OF_POSSESSION]

/** A row name's team code and the rest of it, words single-spaced. */
function splitRowName(rowName: string): { team: string | null; rest: string } {
  const words = (text: string) => text.split(/\s+/).filter(Boolean).join(' ')
  const name = rowName.trim()
  const split = name.indexOf('_')
  if (split < 0) return { team: null, rest: words(name) }
  const team = name.slice(0, split).trim()
  return { team: team || null, rest: words(name.slice(split + 1)) }
}

/** A player row's team code, shirt number and name; null for other rows. */
function playerRow(
  rowName: string
): { team: string; number: number; name: string } | null {
  const { team, rest } = splitRowName(rowName)
  const [number = '', ...name] = rest.split(' ')
  if (!rowName.includes('_') || !/^[+-]?\d+$/.test(number) || !name.length)
    return null
  return team ? { team, number: Number(number), name: name.join(' ') } : null
}

/**
 * The kind of timeline row a FIFA annotation came from, by its category, which
 * is the row's name: `<team>_<phase>` is a phase row, `<team>_<number> <name>`
 * a player row, anything else an event row. Keep in step with `classify_row`
 * in `parsers/fifa_timeline.rs`.
 */
export function fifaRowKind(rowName: string): FifaRowKind {
  if (!rowName.includes('_')) return 'event'
  const { rest } = splitRowName(rowName)
  if (PHASES.includes(rest.toUpperCase())) return 'phase'
  const [number = '', ...name] = rest.split(' ')
  return /^[+-]?\d+$/.test(number) && name.length > 0 ? 'player' : 'event'
}

/** A row's team code; null for a row without one, such as `KICK OFF`. */
export function fifaRowTeam(rowName: string): string | null {
  return splitRowName(rowName).team
}

/**
 * What a row is about, without its team code: `AAA_THROW IN` is `THROW IN`, and
 * `KICK OFF`, which has none, is itself.
 */
export function fifaRowType(rowName: string): string {
  return splitRowName(rowName).rest
}

const nameWords = (name: string) =>
  new Set(
    name
      .toLowerCase()
      .split(/[^\p{L}]+/u)
      .filter(Boolean)
  )

/**
 * Which side each team code of the player rows plays for: the side whose
 * players share a shirt number and a name word with most of the code's rows,
 * as the import matches them (`match_players` in `parsers/fifa_timeline.rs`).
 * A code whose rows match no player, or both sides equally, has no side.
 */
export function fifaTeamSides(
  rowNames: string[],
  players: ProviderAnalysisPlayer[]
): Map<string, TeamSide> {
  const votes = new Map<string, Record<TeamSide, number>>()
  for (const rowName of rowNames) {
    const row = playerRow(rowName)
    if (!row) continue
    const words = nameWords(row.name)
    for (const player of players) {
      const side = player.side.toLowerCase()
      if (player.jersey !== row.number || (side !== 'home' && side !== 'away'))
        continue
      const shared = [...nameWords(player.name ?? '')].some(word =>
        words.has(word)
      )
      if (!shared) continue
      const count = votes.get(row.team) ?? { home: 0, away: 0 }
      count[side] += 1
      votes.set(row.team, count)
    }
  }
  const sides = new Map<string, TeamSide>()
  for (const [team, { home, away }] of votes) {
    if (home !== away) sides.set(team, home > away ? 'home' : 'away')
  }
  return sides
}
