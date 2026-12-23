import type { Annotation, FifaRowKind } from '@/lib/bindings'
import {
  FIFA_CODER_ID,
  fifaKindOf,
  isLegacyFifa,
} from '@/features/annotation/utils/fifaRows'
import { playlistOrder } from '@/features/timeline/utils/clipPlaylist'

/** What an export takes its annotations from. */
export type ExportScope = 'all' | 'filter' | 'playlist'

/** Where an annotation comes from; `legacy` is FIFA's first import format. */
export type ExportSource = 'own' | FifaRowKind | 'legacy'

/** As `source_of` in `commands/export/annotation_list.rs` tells them apart. */
export function exportSource(annotation: Annotation): ExportSource {
  return fifaKindOf(annotation) ?? (isLegacyFifa(annotation) ? 'legacy' : 'own')
}

/**
 * Whether an annotation has a length, is a moment, or has no known end. An end
 * not after the start makes a moment; FIFA's moments have no end frame, while
 * the user's without one were never ended. `span_of` in `annotation_list.rs`
 * is the same rule.
 */
export function spanOf(
  annotation: Pick<Annotation, 'startFrame' | 'endFrame' | 'coderId'>
): 'interval' | 'point' | 'open' {
  if (annotation.endFrame === null)
    return annotation.coderId === FIFA_CODER_ID ? 'point' : 'open'
  return annotation.endFrame > annotation.startFrame ? 'interval' : 'point'
}

/** `annotations` in the order of `ids`, each once, without those missing. */
export function annotationsOf(
  ids: string[],
  annotations: Annotation[]
): Annotation[] {
  const byId = new Map(annotations.map(a => [a.id, a]))
  return [...new Set(ids)].flatMap(id => byId.get(id) ?? [])
}

/** By start frame, then end frame, then id, as the matrix plays them. */
export function inOrder(annotations: Annotation[]): Annotation[] {
  return annotationsOf(playlistOrder(annotations), annotations)
}

/** `Build up › Short`; a FIFA player's with the action, `10 Ana › PASS`. */
export function annotationText(annotation: Annotation): string {
  const { category, subcategory, label, qualifiers } = annotation
  if (fifaKindOf(annotation) === 'player') {
    const first = qualifiers[0]
    return [subcategory ?? category, first && (first.group ?? first.text)]
      .filter(Boolean)
      .join(' › ')
  }
  const names = [category, subcategory, label].map(name => name?.trim())
  return [...new Set(names)].filter(Boolean).join(' › ')
}

/** Video time as `01:40.0`, with hours once there are any. */
export function clockText(seconds: number): string {
  const tenths = Math.round(Math.max(0, seconds) * 10)
  const two = (value: number) => String(value).padStart(2, '0')
  const minutes = Math.floor(tenths / 600)
  const rest = `${two(Math.floor((tenths % 600) / 10))}.${tenths % 10}`
  return minutes < 60
    ? `${two(minutes)}:${rest}`
    : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${rest}`
}
