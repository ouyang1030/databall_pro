import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Target, AlertCircle, Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AdaptiveDialogContent } from '@/shared/components/AdaptiveDialog'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import {
  teamLabel,
  teamNamesOf,
} from '@/features/annotation/utils/annotationTeam'
import { TimelineFilterBar } from '@/features/timeline/components/TimelineFilterBar'
import { TimelineFilterMenu } from '@/features/timeline/components/TimelineFilterMenu'
import { useTimelineFilter } from '@/features/timeline/hooks/useTimelineFilter'
import { filterParts } from '@/features/timeline/utils/filterText'
import { timeLabel } from '@/features/timeline/utils/matchTime'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'
import {
  choosesAnnotations,
  eventScope,
  eventSide,
  RELATIONS,
  type EventConditions,
  type Relation,
} from '../utils/eventScope'
import { EventOverview, type EventType } from './EventOverview'
import { PassWorkspace } from './PassWorkspace'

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
  const hasData = useTrackingStore(state => state.hasData)
  const isLoading = useTrackingStore(state => state.isLoading)
  const data = useTrackingStore(state => state.providerAnalysis)
  const project = useProjectStore(state => state.currentProject?.id)
  // Another project or dataset starts the explorer anew.
  const [session, setSession] = useState({ project, data, version: 0 })
  if (session.project !== project || session.data !== data)
    setSession({ project, data, version: session.version + 1 })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={850}
        className="bg-workspace border-border text-foreground"
        header={
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Target className="h-5 w-5 text-muted-foreground" />
              {t('analysis.eventDistribution.title')}
            </DialogTitle>
            <DialogDescription className="text-muted-foreground text-xs mt-1">
              {t('analysis.eventDistribution.description')}
            </DialogDescription>
          </DialogHeader>
        }
      >
        {isLoading ? (
          <div className="flex flex-col items-center justify-center py-20 text-muted-foreground gap-2">
            <Loader2 className="h-6 w-6 animate-spin" />
            <span>{t('analysis.eventDistribution.loading')}</span>
          </div>
        ) : !hasData ? (
          <div className="flex items-center gap-2 text-muted-foreground py-16 justify-center border border-dashed border-border rounded-lg">
            <AlertCircle className="h-5 w-5 text-foreground-subtle" />
            <span>{t('analysis.eventDistribution.noData')}</span>
          </div>
        ) : (
          <Explorer
            key={session.version}
            project={project ?? null}
            onJump={() => onOpenChange(false)}
          />
        )}
      </AdaptiveDialogContent>
    </Dialog>
  )
}

function Explorer({
  project,
  onJump,
}: {
  project: string | null
  onJump: () => void
}) {
  const { t } = useTranslation()
  const data = useTrackingStore(state => state.providerAnalysis)
  const drift = useTrackingStore(state => state.driftRate)
  const offset = useTrackingStore(state => state.syncOffset)
  const frameIndex = usePlaybackStore(state => state.frameIndex)
  const fps = usePlaybackStore(state => state.fps)
  const annotations = useAnnotationStore(state => state.annotations).filter(
    annotation => annotation.projectId === project
  )
  const { filter, options, change } = useTimelineFilter(project, true, true)

  const [view, setView] = useState<'overview' | 'passes'>('overview')
  const [visible, setVisible] = useState<Record<EventType, boolean>>({
    pass: true,
    shot: true,
    dribble: true,
    tackle: true,
  })
  const [relation, setRelation] = useState<Relation>('own')
  // `restored`: the filter no longer narrows, so the whole match again.
  const [range, setRange] = useState<'whole' | 'annotated' | 'restored'>(
    'whole'
  )
  const narrowed = choosesAnnotations(filter)
  if (range === 'annotated' && !narrowed) setRange('restored')
  else if (range === 'restored' && narrowed) setRange('whole')

  const index = frameIndex ?? { fps, count: 0, ptsMs: [] }
  const isMapped =
    drift > 0 &&
    Number.isFinite(offset) &&
    (index.ptsMs.length > 0 || index.fps > 0)
  const clock = {
    at: (frame: number) =>
      isMapped ? presentationTimeOfFrame(index, frame) * drift + offset : NaN,
    starts: data?.periodStarts ?? [],
    ends: data?.periodEnds ?? [],
  }
  const annotated = range === 'annotated'
  const conditions: EventConditions = {
    filter,
    sources: options.sources,
    annotated,
    relation,
  }
  const scope = eventScope(conditions, annotations, clock)
  const events = (data?.events ?? []).filter(event =>
    scope.includes(eventSide(event, data?.teams ?? []), event.timestamp)
  )

  const relationName = (of: Relation) => t(`analysis.explorer.relation.${of}`)
  const describe = (of: EventConditions) =>
    [
      of.filter.team
        ? teamLabel(t, of.filter.team, teamNamesOf(data))
        : t('annotation.team.both'),
      timeLabel(of.filter.time ?? 'all', t),
      of.annotated &&
        `${relationName(of.relation)} (${filterParts(
          { ...of.filter, team: undefined, time: undefined },
          t
        )
          .map(({ text }) => text)
          .join(', ')})`,
    ]
      .filter(Boolean)
      .join(', ')

  const hint = !isMapped
    ? t('analysis.explorer.noClock')
    : !narrowed
      ? t('analysis.explorer.chooseFirst')
      : undefined
  const notice =
    range === 'restored'
      ? t('analysis.explorer.restored')
      : annotated && !isMapped
        ? t('analysis.explorer.noClock')
        : annotated && scope.counts[relation] === 0
          ? t('analysis.explorer.noAnnotations')
          : undefined

  return (
    <div
      className={
        'mt-2 grid max-w-full gap-4 ' + (view === 'passes' ? 'w-[72rem]' : '')
      }
    >
      <div className="min-w-0 space-y-2 rounded-lg border border-border bg-panel/40 p-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <TimelineFilterMenu
            inDialog
            filter={filter}
            options={options}
            onChange={change}
          />
          <label className="flex items-center gap-1.5" title={hint}>
            <input
              type="checkbox"
              checked={annotated}
              disabled={!annotated && !!hint}
              onChange={event =>
                setRange(event.target.checked ? 'annotated' : 'whole')
              }
            />
            {t('analysis.explorer.annotated')}
          </label>
          {annotated && (
            <div
              role="group"
              aria-label={t('analysis.explorer.relation.label')}
              className="flex flex-wrap items-center gap-1"
            >
              <span className="text-muted-foreground">
                {t('analysis.explorer.relation.label')}
              </span>
              {RELATIONS.map(of => (
                <button
                  key={of}
                  type="button"
                  aria-pressed={relation === of}
                  onClick={() => setRelation(of)}
                  className="h-7 rounded border border-border px-2 hover:bg-muted aria-pressed:border-primary/40 aria-pressed:bg-primary/15"
                >
                  {relationName(of)} ({scope.counts[of]})
                </button>
              ))}
            </div>
          )}
          {annotated && scope.skipped > 0 && (
            <span className="text-muted-foreground">
              {t('analysis.explorer.skipped', { n: scope.skipped })}
            </span>
          )}
        </div>
        <TimelineFilterBar
          filter={filter}
          teams={options.teams}
          onChange={change}
        />
        {notice && (
          <p role="status" className="text-muted-foreground">
            {notice}
          </p>
        )}
      </div>
      {view === 'passes' && data ? (
        <PassWorkspace
          data={data}
          conditions={conditions}
          annotations={annotations}
          clock={clock}
          toVideo={isMapped ? time => (time - offset) / drift : null}
          describe={describe}
          onBack={() => setView('overview')}
          onJump={onJump}
        />
      ) : (
        <EventOverview
          data={data}
          events={events}
          visible={visible}
          onVisible={setVisible}
          onPasses={() => setView('passes')}
        />
      )}
    </div>
  )
}
