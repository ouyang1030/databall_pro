import { useState } from 'react'
import type { Annotation } from '@/lib/bindings'
import {
  useTimelineFilter,
  type FilterOptions,
} from '@/features/timeline/hooks/useTimelineFilter'
import { useClipPlaylistStore } from '@/features/timeline/stores/clipPlaylistStore'
import {
  filterCount,
  type TimelineFilter,
} from '@/features/timeline/utils/timelineFilter'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import {
  annotationsOf,
  inOrder,
  type ExportScope,
} from '../utils/annotationSelection'

export interface ExportSelection {
  scope: ExportScope
  setScope: (scope: ExportScope) => void
  /** How many annotations each scope holds; null while there is no list. */
  counts: Record<'all' | 'filter', number> & { playlist: number | null }
  /** How many of the playing list are gone. */
  missing: number
  /** The scope's annotations, in the order they are exported. */
  annotations: Annotation[]
  /** Those of them the user keeps. */
  chosen: Annotation[]
  isChosen: (annotation: Annotation) => boolean
  choose: (annotations: Annotation[], chosen: boolean) => void
  filter: TimelineFilter
  options: FilterOptions
  changeFilter: (filter: TimelineFilter) => void
}

/**
 * The annotations an export dialog takes, for as long as it is open: all of
 * the project's, those the Timeline's filter passes, or the list a matrix
 * number was playing when the dialog opened, less those the user leaves out.
 * `isUsual` says which are chosen until the user says otherwise.
 */
export function useExportSelection(
  projectId: string,
  isUsual: (annotation: Annotation) => boolean = () => true
): ExportSelection {
  const { filter, options, passing, change } = useTimelineFilter(projectId)
  const all = useAnnotationStore(state => state.annotations)
  const pendingId = useCodeWindowStore(state => state.pendingAnnotationId)
  // The list ends when the playhead moves away: keep it as it was.
  const [listIds] = useState(() => {
    const { playlist } = useClipPlaylistStore.getState()
    return playlist?.projectId === projectId ? playlist.ids : null
  })
  const [scope, setScope] = useState<ExportScope>(
    filterCount(filter) > 0 ? 'filter' : 'all'
  )
  const [picks, setPicks] = useState<ReadonlyMap<string, boolean>>(new Map())

  // The one being recorded has no end yet.
  const isDone = (annotation: Annotation) => annotation.id !== pendingId
  const project = all.filter(a => a.projectId === projectId && isDone(a))
  const filtered = passing.filter(isDone)
  const listed = listIds ? annotationsOf(listIds, project) : null
  const annotations =
    scope === 'playlist' && listed
      ? listed
      : inOrder(scope === 'filter' ? filtered : project)
  const isChosen = (annotation: Annotation) =>
    picks.get(annotation.id) ?? isUsual(annotation)

  return {
    scope,
    setScope,
    counts: {
      all: project.length,
      filter: filtered.length,
      playlist: listed?.length ?? null,
    },
    missing: listIds && listed ? new Set(listIds).size - listed.length : 0,
    annotations,
    chosen: annotations.filter(isChosen),
    isChosen,
    choose: (changed, chosen) =>
      setPicks(
        new Map([...picks, ...changed.map(a => [a.id, chosen] as const)])
      ),
    filter,
    options,
    changeFilter: change,
  }
}
