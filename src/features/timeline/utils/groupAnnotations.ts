import type { TFunction } from 'i18next'
import type { Annotation, CodeWindowLayout } from '@/lib/bindings'
import { isTagButton } from '@/features/annotation/utils/annotationTag'

export interface TrackGroup {
  key: string
  label: string
  items: Annotation[]
}

export type TimelineGroupingMode = 'category' | 'subcategory'

/** The grouping modes, one of which a remembered choice must be. */
export const TIMELINE_GROUPING_MODES: TimelineGroupingMode[] = [
  'category',
  'subcategory',
]

const UNCATEGORIZED = 'Uncategorized'

/** A row's name as shown: the row without a category in the UI's language. */
export function trackGroupLabel(label: string, t: TFunction): string {
  return label === UNCATEGORIZED
    ? t('timeline.uncategorized', { defaultValue: 'Uncategorized' })
    : label
}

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
        isTagButton(button) &&
        trimmed(button.category) !== '' &&
        trimmed(button.subcategory) !== ''
    )
  )
}

/**
 * Whether annotations are already filed by subcategory, so that they keep the
 * Subcategory grouping after the layout changes to a flat one.
 */
export function hasSubcategories(annotations: Annotation[]): boolean {
  return annotations.some(annotation => trimmed(annotation.subcategory) !== '')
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
