import type { Annotation } from '@/lib/bindings'

export interface TrackGroup {
  category: string
  items: Annotation[]
}

export function useGroupedTracks(annotations: Annotation[]): TrackGroup[] {
  const groups: Record<string, Annotation[]> = {}

  annotations.forEach(a => {
    const key = a.category || 'Uncategorized'
    if (!groups[key]) groups[key] = []
    groups[key].push(a)
  })

  return Object.entries(groups)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([category, items]) => ({ category, items }))
}
