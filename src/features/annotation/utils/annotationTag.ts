import type { AnnotationTag, CodeButton } from '@/lib/bindings'

/** A button that records an annotation. Text headers create nothing;
 *  qualifier and team buttons change an annotation, never record one. A
 *  missing type is the legacy form of a tag button. */
export function isTagButton(button: CodeButton): boolean {
  return (
    button.buttonType !== 'text' &&
    button.buttonType !== 'qualifier' &&
    button.buttonType !== 'team'
  )
}

/** Shared by recording, replacement and timeline presentation. */
export function codeButtonTag(button: CodeButton): AnnotationTag | null {
  if (!isTagButton(button)) return null
  const normalize = (value: string) =>
    value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  const label = normalize(button.label)
  const subcategory = normalize(button.subcategory ?? '')
  return {
    category: button.category,
    subcategory: button.subcategory ?? null,
    label:
      button.subcategory &&
      (label === subcategory ||
        (label === 'delayrecovery' && subcategory === 'delayandrecovery'))
        ? ''
        : button.label,
  }
}

export function sameTag(a: AnnotationTag, b: AnnotationTag): boolean {
  return (
    a.category === b.category &&
    (a.subcategory ?? null) === (b.subcategory ?? null) &&
    a.label === b.label
  )
}

export function annotationTag(tag: AnnotationTag): AnnotationTag {
  return {
    category: tag.category,
    subcategory: tag.subcategory ?? null,
    label: tag.label,
  }
}

export function tagName(tag: AnnotationTag): string {
  return tag.label || tag.subcategory || tag.category
}

export function tagPath(tag: AnnotationTag): string {
  return [tag.category, tag.subcategory, tag.label].filter(Boolean).join(' / ')
}

export function tagColor(
  tag: AnnotationTag,
  buttons: CodeButton[] = []
): string {
  const match = buttons.find(button => {
    const mapped = codeButtonTag(button)
    return mapped && sameTag(mapped, tag)
  })
  if (match) return match.color
  let hash = 0
  for (const char of tagPath(tag))
    hash = char.charCodeAt(0) + ((hash << 5) - hash)
  return `#${(hash & 0x00ffffff).toString(16).padStart(6, '0')}`
}
