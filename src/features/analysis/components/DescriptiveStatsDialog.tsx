import { fifaKindOf } from '@/features/annotation/utils/fifaRows'
import { useTimelineFilter } from '@/features/timeline/hooks/useTimelineFilter'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PieChart } from 'lucide-react'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  AdaptiveDialogContent,
  ANALYSIS_WIDTH,
} from '@/shared/components/AdaptiveDialog'
import { Segments } from '@/shared/components/Segments'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import {
  inScope,
  SOURCE_GROUPS,
  statSources,
  type SourceKind,
} from '../utils/statSources'
import { ScopeBar } from './ScopeBar'
import { StatsSelect, DistributionView, FlowView } from './StatsCharts'

interface DescriptiveStatsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function DescriptiveStatsDialog({
  open,
  onOpenChange,
}: DescriptiveStatsDialogProps) {
  const { t } = useTranslation()
  const projectId = useProjectStore(s => s.currentProject?.id)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={ANALYSIS_WIDTH}
        aria-describedby={undefined}
        header={
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <PieChart className="size-5" />
              {t('analysis.descriptiveStats.title')}
            </DialogTitle>
          </DialogHeader>
        }
      >
        {open && (
          <Statistics
            key={projectId}
            projectId={projectId}
            onJump={() => onOpenChange(false)}
          />
        )}
      </AdaptiveDialogContent>
    </Dialog>
  )
}

function Statistics({
  projectId,
  onJump,
}: {
  projectId?: string
  onJump: () => void
}) {
  const { t } = useTranslation()
  const annotations = useAnnotationStore(s => s.annotations)
  const analysis = useTrackingStore(s => s.providerAnalysis)
  const syncOffset = useTrackingStore(s => s.syncOffset)
  const driftRate = useTrackingStore(s => s.driftRate)
  const fps = usePlaybackStore(s => s.fps)
  const index = usePlaybackStore(s => s.frameIndex)
  const [view, setView] = useState<'distribution' | 'transitions'>(
    'distribution'
  )
  const [kind, setKind] = useState('')
  const shared = useTimelineFilter(projectId ?? null, true)
  const { filter, options, passing } = shared
  const sources = statSources({
    // The chosen sources whole: what they can be counted by does not change
    // with the rest of the filter.
    annotations: annotations.filter(
      a => a.projectId === projectId && options.sources.includes(fifaKindOf(a))
    ),
    analysis,
    index: index ?? { fps, count: 0, ptsMs: [] },
    syncOffset,
    driftRate,
    success: t('analysis.stats.success'),
    failure: t('analysis.stats.failure'),
    sides: { home: t('annotation.team.home'), away: t('annotation.team.away') },
  })
  const source = sources.find(s => s.kind === kind) ?? sources[0]
  const names: Record<SourceKind, string> = {
    annotations: t('analysis.stats.myAnnotations'),
    phase: t('analysis.stats.fifaPhases'),
    event: t('analysis.stats.fifaEvents'),
    player: t('analysis.stats.fifaPlayers'),
    match: t('analysis.stats.eventData'),
  }
  const sourceGroups = SOURCE_GROUPS.map(({ group, kinds }) => ({
    label: t(`analysis.stats.group.${group}`),
    options: kinds
      .filter(kind => sources.some(s => s.kind === kind))
      .map((kind): [string, string] => [kind, names[kind]]),
  })).filter(group => group.options.length > 0)
  const passingIds = new Set(passing.map(a => a.id))
  const rows = (source?.rows ?? []).filter(row =>
    row.id === undefined
      ? inScope(row, filter.time ?? 'all') &&
        (!filter.team || row.side === filter.team)
      : passingIds.has(row.id)
  )
  const views = {
    rows,
    filterKey: JSON.stringify(filter),
    onJump,
  }
  return (
    <div className="grid min-w-0 gap-4">
      {/* Events have no tags for the rest of the filter to look at. */}
      <ScopeBar shared={shared} applied={source?.kind !== 'match'} />
      {source ? (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-4">
          <div className="min-w-44">
            <StatsSelect
              label={t('analysis.stats.source')}
              value={source.kind}
              groups={sourceGroups}
              onChange={setKind}
            />
          </div>
          <Segments
            name="stats-view"
            label={t('analysis.view')}
            value={view}
            onChange={setView}
            options={[
              {
                value: 'distribution',
                label: t('analysis.stats.distribution'),
              },
              { value: 'transitions', label: t('analysis.stats.transitions') },
            ]}
          />
          {/* Both stay mounted and keep their choices. */}
          <DistributionView
            key={`distribution ${source.kind}`}
            active={view === 'distribution'}
            {...views}
            source={source}
          />
          <FlowView
            key={`transitions ${source.kind}`}
            active={view === 'transitions'}
            {...views}
            source={source}
          />
        </div>
      ) : (
        <p className="py-12 text-center text-sm text-muted-foreground">
          {t(
            filter.sources
              ? 'analysis.scope.empty'
              : 'analysis.descriptiveStats.noData'
          )}
        </p>
      )}
    </div>
  )
}
