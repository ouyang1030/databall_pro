import { useTranslation } from 'react-i18next'
import type { Annotation } from '@/lib/bindings'
import { sourceName } from '@/features/timeline/utils/filterText'
import type { ExportGroup } from '../components/ExportAnnotations'
import {
  exportSource,
  type ExportScope,
  type ExportSource,
} from '../utils/annotationSelection'

const SOURCES: ExportSource[] = ['own', 'phase', 'event', 'player', 'legacy']

/**
 * `annotations` by source, in the Timeline's order; a playing list in one
 * piece, which keeps its order. `apart` puts some annotations at the end, in a
 * group of their own.
 */
export function useExportGroups(
  scope: ExportScope,
  annotations: Annotation[],
  apart?: { name: string; holds: (annotation: Annotation) => boolean }
): ExportGroup[] {
  const { t } = useTranslation()
  const names: Record<ExportSource, string> = {
    own: sourceName(null, t),
    phase: sourceName('phase', t),
    event: sourceName('event', t),
    player: sourceName('player', t),
    legacy: t('export.scope.legacy'),
  }
  const rest = apart ? annotations.filter(a => !apart.holds(a)) : annotations
  const groups: ExportGroup[] =
    scope === 'playlist'
      ? [{ key: 'list', name: t('playlist.label'), annotations: rest }]
      : SOURCES.map(source => ({
          key: source,
          name: names[source],
          hint:
            source === 'legacy' ? t('timeline.fifaFilter.legacy') : undefined,
          annotations: rest.filter(a => exportSource(a) === source),
        }))
  if (apart)
    groups.push({
      key: 'apart',
      name: apart.name,
      annotations: annotations.filter(apart.holds),
    })
  return groups.filter(group => group.annotations.length > 0)
}
