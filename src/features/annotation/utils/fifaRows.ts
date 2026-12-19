import type { FifaRowKind } from '@/lib/bindings'

/** The coder of the annotations a FIFA coded timeline was imported as. */
export const FIFA_CODER_ID = 'FIFA'

/** The phases a FIFA phase row names after its team code. */
const PHASES = [
  'BUILD UP',
  'PROGRESSION',
  'FINAL THIRD',
  'COUNTER ATTACK',
  'ATTACKING TRANSITION',
  'PRESS',
  'BLOCK',
  'COUNTER PRESS',
  'DEFENSIVE TRANSITION',
  'RECOVERY',
]

/**
 * The kind of timeline row a FIFA annotation came from, by its category, which
 * is the row's name: `<team>_<phase>` is a phase row, `<team>_<number> <name>`
 * a player row, anything else an event row. Keep in step with `classify_row`
 * in `parsers/fifa_timeline.rs`.
 */
export function fifaRowKind(rowName: string): FifaRowKind {
  const name = rowName.trim()
  const split = name.indexOf('_')
  if (split < 0) return 'event'
  const rest = name
    .slice(split + 1)
    .split(/\s+/)
    .filter(Boolean)
    .join(' ')
  if (PHASES.includes(rest.toUpperCase())) return 'phase'
  const [number = '', ...playerName] = rest.split(' ')
  return /^[+-]?\d+$/.test(number) && playerName.length > 0 ? 'player' : 'event'
}
