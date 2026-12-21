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
  scopes,
  SOURCE_GROUPS,
  statSources,
  type SourceKind,
  type TimeScope,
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
  const [team, setTeam] = useState('*')
  const [kind, setKind] = useState('')
  const [scope, setScope] = useState<TimeScope>('all')
  const sources = statSources({
    annotations: annotations.filter(a => a.projectId === projectId),
    analysis,
    index: index ?? { fps, count: 0, ptsMs: [] },
    syncOffset,
    driftRate,
    success: t('analysis.stats.success'),
    failure: t('analysis.stats.failure'),
    sides: { home: t('annotation.team.home'), away: t('annotation.team.away') },
  })
  const source = sources.find(s => s.kind === kind) ?? sources[0]
  if (!source)
    return (
      <p className="text-center text-sm text-muted-foreground py-12">
        {t('analysis.descriptiveStats.noData')}
      </p>
    )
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
  const timeLabels = {
    all: t('analysis.descriptiveStats.timeFilters.fullMatch'),
    fh: t('analysis.descriptiveStats.timeFilters.firstHalf'),
    sh: t('analysis.descriptiveStats.timeFilters.secondHalf'),
  }
  const rows = source.rows.filter(
    r => (team === '*' || team === 'team:' + r.team) && inScope(r, scope)
  )
  const teamOptions: [string, string][] = [
    ['*', t('analysis.eventDistribution.allTeams')],
  ]
  for (const [id, name] of source.teams) teamOptions.push(['team:' + id, name])
  const filterKey = JSON.stringify([team, scope])
  return (
    <div className="grid gap-4 min-w-0">
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3">
        <StatsSelect
          label={t('analysis.stats.source')}
          value={source.kind}
          groups={sourceGroups}
          onChange={v => {
            setKind(v)
            setTeam('*')
          }}
        />
        {source.teams.size > 0 && (
          <StatsSelect
            label={t('analysis.eventDistribution.team')}
            options={teamOptions}
            value={team}
            onChange={setTeam}
          />
        )}
        <StatsSelect
          label={t('analysis.descriptiveStats.timeScope')}
          value={scope}
          options={scopes.map(s => [
            s,
            s === 'all' || s === 'fh' || s === 'sh'
              ? timeLabels[s]
              : s.replace('-', '′ – ') +
                '′' +
                (s === '75-90' || s === '30-45' ? '+' : ''),
          ])}
          onChange={v => setScope(v as TimeScope)}
        />
      </div>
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
    </div>
  )
}
