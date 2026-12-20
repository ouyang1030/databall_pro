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
        button.buttonType !== 'qualifier' &&
        trimmed(button.category) !== '' &&
        trimmed(button.subcategory) !== ''
    )
  )
}

/** `bySubcategory` picks annotations grouped by subcategory in either mode. */
export function groupAnnotations(
  annotations: Annotation[],
  mode: TimelineGroupingMode = 'category',
  bySubcategory?: (annotation: Annotation) => boolean
): TrackGroup[] {
  const groups: Record<string, Annotation[]> = {}

  annotations.forEach(a => {
    const category = trimmed(a.category) || UNCATEGORIZED
    const key =
      mode === 'subcategory' || bySubcategory?.(a)
        ? trimmed(a.subcategory) || category
        : category
    if (!groups[key]) groups[key] = []
    groups[key].push(a)
  })

  // Numbers by value: `AAA_2 …` before `AAA_10 …`.
  return Object.entries(groups)
    .sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true }))
    .map(([label, items]) => ({ key: label, label, items }))
}
