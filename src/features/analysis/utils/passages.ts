import type { Passage, PlayerPassages } from '@/lib/bindings'

/** Minutes, as the analysis has them. */
export const LENGTHS = [1, 3, 5, 10] as const
type Length = (typeof LENGTHS)[number]
export type Measure = 'distance' | 'fast'
export type PassageKey = `${Measure} ${Length}`

export const passageKey = (measure: Measure, minutes: Length): PassageKey =>
  `${measure} ${minutes}`

/** What a column holds of a player; null where the time was too short. */
export function passageOf(
  player: PlayerPassages,
  key: PassageKey
): { minutes: number; passage: Passage; rate: number } | null {
  const [measure, length] = key.split(' ') as [Measure, string]
  const minutes = Number(length)
  const passage = player.lengths.find(of => of.minutes === minutes)?.[measure]
  if (!passage) return null
  const metres = measure === 'fast' ? passage.fastMetres : passage.metres
  return { minutes, passage, rate: metres / minutes }
}
