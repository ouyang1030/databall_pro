import { fifaKindOf } from '@/features/annotation/utils/fifaRows'
import { TimelineFilterBar } from '@/features/timeline/components/TimelineFilterBar'
import { TimelineFilterMenu } from '@/features/timeline/components/TimelineFilterMenu'
import { useTimelineFilter } from '@/features/timeline/hooks/useTimelineFilter'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PieChart, GitMerge } from 'lucide-react'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AdaptiveDialogContent } from '@/shared/components/AdaptiveDialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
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
        preferredWidth={1060}
        header={
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <PieChart className="size-5" />
              {t('analysis.descriptiveStats.title')}
            </DialogTitle>
            <DialogDescription>
              {t('analysis.descriptiveStats.description')}
            </DialogDescription>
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
  const [tab, setTab] = useState('sunburst')
  const [kind, setKind] = useState('')
  const { filter, options, passing, change } = useTimelineFilter(
    projectId ?? null,
    true
  )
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
  const filterKey = JSON.stringify(filter)
  // Events have no tags for the other parts of the filter to look at.
  const isPartlyUsed =
    source?.kind === 'match' &&
    (filter.codes.length > 0 ||
      filter.qualifiers.length > 0 ||
      filter.hasNotes ||
      filter.openEnded)
  return (
    <div className="grid gap-4 min-w-0">
      <div className="grid gap-2 min-w-0">
        <div className="flex flex-wrap items-end gap-3">
          {source && (
            <div className="min-w-48">
              <StatsSelect
                label={t('analysis.stats.source')}
                value={source.kind}
                groups={sourceGroups}
                onChange={setKind}
              />
            </div>
          )}
          <TimelineFilterMenu
            inDialog
            filter={filter}
            options={options}
            onChange={change}
          />
        </div>
        <TimelineFilterBar
          filter={filter}
          teams={options.teams}
          onChange={change}
        />
        {isPartlyUsed && (
          <p className="text-xs text-muted-foreground">
            {t('analysis.stats.eventFilter')}
          </p>
        )}
      </div>
      {source ? (
        <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-3">
          <div className="flex flex-wrap gap-2 justify-between items-center border-b border-border pb-2">
            <TabsList className="max-w-full">
              <TabsTrigger value="sunburst">
                <PieChart className="size-4" />
                {t('analysis.descriptiveStats.sunburst')}
              </TabsTrigger>
              <TabsTrigger value="sankey">
                <GitMerge className="size-4" />
                {t('analysis.descriptiveStats.sankey')}
              </TabsTrigger>
            </TabsList>
            <span className="text-xs text-muted-foreground tabular-nums">
              {t('analysis.stats.records', { count: rows.length })}
            </span>
          </div>
          <TabsContent
            forceMount
            value="sunburst"
            className="min-w-0 data-[state=inactive]:hidden"
          >
            <DistributionView
              key={source.kind}
              active={tab === 'sunburst'}
              source={source}
              rows={rows}
              filterKey={filterKey}
              onJump={onJump}
            />
          </TabsContent>
          <TabsContent
            forceMount
            value="sankey"
            className="min-w-0 data-[state=inactive]:hidden"
          >
            <FlowView
              key={source.kind}
              active={tab === 'sankey'}
              source={source}
              rows={rows}
              filterKey={filterKey}
              onJump={onJump}
            />
          </TabsContent>
        </Tabs>
      ) : (
        <p className="text-center text-sm text-muted-foreground py-12">
          {t('analysis.descriptiveStats.noData')}
        </p>
      )}
    </div>
  )
}
