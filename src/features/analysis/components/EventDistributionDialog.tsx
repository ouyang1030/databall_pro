import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Target, AlertCircle, Loader2 } from 'lucide-react'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useTimelineFilter } from '@/features/timeline/hooks/useTimelineFilter'
import {
  AdaptiveDialogContent,
  ANALYSIS_WIDTH,
} from '@/shared/components/AdaptiveDialog'
import { Segments } from '@/shared/components/Segments'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import type { ProviderAnalysisData } from '@/lib/bindings'
import { useDataClock } from '../hooks/useDataClock'
import {
  useAnnotated,
  useComparison,
  useDatasetVersion,
} from '../hooks/useScope'
import {
  eventScope,
  eventSide,
  RELATIONS,
  type EventConditions,
  type Relation,
} from '../utils/eventScope'
import { EventOverview } from './EventOverview'
import { PassWorkspace } from './PassWorkspace'
import { ScopeBar } from './ScopeBar'

interface EventDistributionDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** The Event Explorer: where events happen, and where passes go. */
export function EventDistributionDialog({
  open,
  onOpenChange,
}: EventDistributionDialogProps) {
  const { t } = useTranslation()
  const isLoading = useTrackingStore(state => state.isLoading)
  const data = useTrackingStore(state => state.providerAnalysis)
  const hasData = useTrackingStore(state => state.hasData)
  const version = useDatasetVersion()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={ANALYSIS_WIDTH}
        aria-describedby={undefined}
        header={
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Target className="size-5" />
              {t('analysis.eventDistribution.title')}
            </DialogTitle>
          </DialogHeader>
        }
      >
        {isLoading ? (
          <div className="flex flex-col items-center justify-center py-20 text-muted-foreground gap-2">
            <Loader2 className="h-6 w-6 animate-spin" />
            <span>{t('analysis.eventDistribution.loading')}</span>
          </div>
        ) : !hasData || !data ? (
          <div className="flex items-center gap-2 text-muted-foreground py-16 justify-center">
            <AlertCircle className="h-5 w-5 text-foreground-subtle" />
            <span>{t('analysis.eventDistribution.noData')}</span>
          </div>
        ) : (
          <Explorer
            key={version}
            data={data}
            onJump={() => onOpenChange(false)}
          />
        )}
      </AdaptiveDialogContent>
    </Dialog>
  )
}

function Explorer({
  data,
  onJump,
}: {
  data: ProviderAnalysisData
  onJump: () => void
}) {
  const { t } = useTranslation()
  const project = useProjectStore(state => state.currentProject?.id ?? null)
  const annotations = useAnnotationStore(state => state.annotations).filter(
    annotation => annotation.projectId === project
  )
  const clock = useDataClock()
  const shared = useTimelineFilter(project, true, true)
  const range = useAnnotated(shared.filter)
  const comparison = useComparison<EventConditions>()
  const [view, setView] = useState<'overview' | 'passes'>('overview')
  const [relation, setRelation] = useState<Relation>('own')

  const conditions: EventConditions = {
    filter: shared.filter,
    sources: shared.options.sources,
    annotated: range.annotated,
    relation,
  }
  const scope = eventScope(conditions, annotations, clock)
  const events = data.events.filter(event =>
    scope.includes(eventSide(event, data.teams), event.timestamp)
  )
  const relationName = (of: Relation) => t(`analysis.explorer.relation.${of}`)

  return (
    <div className="grid min-w-0 gap-4">
      <ScopeBar
        shared={shared}
        range={range}
        isUnmapped={!clock.toVideo}
        comparison={comparison}
        isPinHidden={view !== 'passes'}
        live={conditions}
        describe={of => (of.annotated ? relationName(of.relation) : undefined)}
      >
        <Segments
          name="relation"
          label={t('analysis.explorer.relation.label')}
          value={relation}
          onChange={setRelation}
          options={RELATIONS.map(of => ({
            value: of,
            label: `${relationName(of)} ${scope.counts[of]}`,
          }))}
        />
        {scope.skipped > 0 && (
          <span className="text-muted-foreground">
            {t('analysis.explorer.skipped', { n: scope.skipped })}
          </span>
        )}
      </ScopeBar>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-4">
        <Segments
          name="explorer-view"
          label={t('analysis.view')}
          value={view}
          onChange={setView}
          options={[
            { value: 'overview', label: t('analysis.explorer.allEvents') },
            {
              value: 'passes',
              label: t('analysis.explorer.attempts'),
              unavailable: data.events.some(of => of.eventType === 'pass')
                ? undefined
                : t('analysis.explorer.noPasses'),
            },
          ]}
        />
        {/* Both stay mounted and keep their conditions. */}
        <EventOverview
          active={view === 'overview'}
          data={data}
          events={events}
          clock={clock}
          toVideo={clock.toVideo}
          onJump={onJump}
        />
        <PassWorkspace
          active={view === 'passes'}
          data={data}
          conditions={conditions}
          comparison={comparison}
          annotations={annotations}
          clock={clock}
          toVideo={clock.toVideo}
          onJump={onJump}
        />
      </div>
    </div>
  )
}
