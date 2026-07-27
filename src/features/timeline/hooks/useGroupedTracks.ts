import type { Annotation, CodeWindowLayout } from '@/lib/bindings'

export interface TrackGroup {
  key: string
  label: string
  items: Annotation[]
}

export type TimelineGroupingMode = 'category' | 'subcategory'

const UNCATEGORIZED = 'Uncategorized'

function trimmed(value: string | null | undefined): string {
  return value?.trim() ?? ''
}

/**
 * Detect a real three-level code scheme from buttons that can create
 * annotations. Text buttons are layout headings only; a missing buttonType is
 * the legacy representation of a Tag and remains actionable.
 */
export function supportsSubcategoryGrouping(
  layout: CodeWindowLayout | null
): boolean {
  return Boolean(
    layout?.buttons.some(
      button =>
        button.buttonType !== 'text' &&
        trimmed(button.category) !== '' &&
        trimmed(button.subcategory) !== ''
    )
  )
}

export function groupAnnotations(
  annotations: Annotation[],
  mode: TimelineGroupingMode
): TrackGroup[] {
  const groups: Record<string, Annotation[]> = {}

  annotations.forEach(a => {
    const category = trimmed(a.category) || UNCATEGORIZED
    const key =
      mode === 'subcategory' ? trimmed(a.subcategory) || category : category
    if (!groups[key]) groups[key] = []
    groups[key].push(a)
  })

  return Object.entries(groups)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([label, items]) => ({ key: label, label, items }))
}

export function useGroupedTracks(
  annotations: Annotation[],
  mode: TimelineGroupingMode = 'category'
): TrackGroup[] {
  return groupAnnotations(annotations, mode)
}
