import type {
  FifaRowKind,
  ProviderAnalysisPlayer,
  TeamSide,
} from '@/lib/bindings'

/** The coder of imported FIFA timeline annotations. */
export const FIFA_CODER_ID = 'FIFA'

/** The categories the import files FIFA phases under. */
export const FIFA_IN_POSSESSION = 'In Possession'
export const FIFA_OUT_OF_POSSESSION = 'Out of Possession'

/** The Pitch's team colors, which FIFA player buttons and clips take. */
export const FIFA_TEAM_COLORS: Record<TeamSide, string> = {
  home: '#EF4444',
  away: '#3B82F6',
}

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
/**
 * The event rows of FIFA's coded timelines, without team code, as a delivery's
 * timelines name them: the FIFA events template offers them before any import.
 */
export const FIFA_EVENT_TYPES = [
  'ASSIST',
  'ATTEMPT AT GOAL',
  'BALL PROGRESSION',
  'CORNER',
  'CROSS',
  'FOUL AGAINST',
  'FOUL FOR',
  'FREE KICK',
  'GOAL',
  'GOAL KICK',
  'KICK OFF',
  'LONG BALL',
  'OFFSIDE',
  'THROW IN',
]
/** The phases a FIFA phase row names after its team code. */
const PHASES = [...FIFA_PHASES_IN_POSSESSION, ...FIFA_PHASES_OUT_OF_POSSESSION]

/** A row name's team code and the rest, single-spaced. */
function splitRowName(rowName: string): { team: string | null; rest: string } {
  const words = (text: string) => text.split(/\s+/).filter(Boolean).join(' ')
  const name = rowName.trim()
  const split = name.indexOf('_')
  if (split < 0) return { team: null, rest: words(name) }
  const team = name.slice(0, split).trim()
  return { team: team || null, rest: words(name.slice(split + 1)) }
}

/** A player row's team code, shirt number and name. */
function playerRow(
  rowName: string
): { team: string; number: number; name: string } | null {
  const { team, rest } = splitRowName(rowName)
  const [number = '', ...name] = rest.split(' ')
  if (!rowName.includes('_') || !/^[+-]?\d+$/.test(number) || !name.length)
    return null
  return team ? { team, number: Number(number), name: name.join(' ') } : null
}

/** A row's kind by its name; keep in step with `classify_row` in Rust. */
export function fifaRowKind(rowName: string): FifaRowKind {
  if (!rowName.includes('_')) return 'event'
  const { rest } = splitRowName(rowName)
  if (PHASES.includes(rest.toUpperCase())) return 'phase'
  const [number = '', ...name] = rest.split(' ')
  return /^[+-]?\d+$/.test(number) && name.length > 0 ? 'player' : 'event'
}

/** A row's team code; null without one (`KICK OFF`). */
export function fifaRowTeam(rowName: string): string | null {
  return splitRowName(rowName).team
}

/** A row name without its team code: `AAA_THROW IN` is `THROW IN`. */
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
 * Each team code's side: the side most of its player rows match by shirt
 * number and a name word, as `match_players` in Rust; undecided codes get none.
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
