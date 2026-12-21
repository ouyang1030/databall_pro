import type { Annotation, FifaRowKind } from '@/lib/bindings'

/** The coder of imported FIFA timeline annotations. */
export const FIFA_CODER_ID = 'FIFA'

/** The categories the import files FIFA phases under. */
export const FIFA_IN_POSSESSION = 'In Possession'
export const FIFA_OUT_OF_POSSESSION = 'Out of Possession'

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
 * The kind of each FIFA template, which the import writes as the scheme
 * version; keep in step with `scheme_version` in `parsers/fifa_timeline.rs`.
 */
export const FIFA_SCHEMES: Record<FifaRowKind, string> = {
  phase: 'FIFA-phase-v2',
  event: 'FIFA-event-v2',
  player: 'FIFA-player-v2',
}

/**
 * An imported FIFA annotation's kind; null for any other annotation,
 * including FIFA ones of the first import format, which show as plain rows.
 */
export function fifaKindOf(
  annotation: Pick<Annotation, 'coderId' | 'schemeVersion'>
): FifaRowKind | null {
  if (annotation.coderId !== FIFA_CODER_ID) return null
  const kinds = Object.keys(FIFA_SCHEMES) as FifaRowKind[]
  return (
    kinds.find(kind => FIFA_SCHEMES[kind] === annotation.schemeVersion) ?? null
  )
}

/** A FIFA annotation of the first import format, which reimporting renews. */
export function isLegacyFifa(
  annotation: Pick<Annotation, 'coderId' | 'schemeVersion'>
): boolean {
  return annotation.coderId === FIFA_CODER_ID && fifaKindOf(annotation) === null
}
