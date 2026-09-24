import type { CodeButton } from '@/lib/bindings'
import { codeButtonTag } from '@/features/annotation/utils/annotationTag'

function fallbackColor(name: string): string {
  let hash = 0
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  return `hsl(${hash % 360}, 65%, 55%)`
}

/** The first real Tag in layout order supplies each hierarchy level's color. */
export function createTagColors(buttons: CodeButton[]) {
  const paths = new Map<string, string>()
  for (const button of buttons) {
    const tag = codeButtonTag(button)
    if (!tag || !button.color) continue

    const subcategory = tag.subcategory || 'Uncategorized'
    const entries = [
      [tag.category],
      [tag.category, subcategory],
      [tag.category, subcategory, tag.label],
    ]

    for (const path of entries) {
      const key = JSON.stringify(path)
      if (!paths.has(key)) paths.set(key, button.color)
    }
  }

  return {
    forPath(path: string[]): string {
      for (let length = path.length; length > 0; length--) {
        const color = paths.get(JSON.stringify(path.slice(0, length)))
        if (color) return color
      }
      return fallbackColor(path[0] ?? '')
    },
  }
}
