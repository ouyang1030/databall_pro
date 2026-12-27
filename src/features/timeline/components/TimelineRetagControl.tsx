import { ArrowLeftRight, LoaderCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from '@/components/ui/tooltip'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useCodeWindowBridgeStore } from '@/shared/stores/codeWindowBridgeStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { activateTimelineRetag } from '@/lib/commands/timeline-retag-command'
import {
  codeButtonTag,
  tagPath,
} from '@/features/annotation/utils/annotationTag'

/** What the replacement is waiting for, or why it failed. */
export function TimelineRetagStatus() {
  const { t } = useTranslation()
  const session = useAnnotationRetagStore(state => state.session)
  const error = useAnnotationRetagStore(state => state.error)
  const hasSelection = useAnnotationStore(state =>
    state.annotations.some(a => a.id === state.selectedAnnotationId)
  )
  if (!hasSelection && !session) return null
  const status =
    error ??
    (session
      ? session.draftTag
        ? t('timeline.retag.preview', {
            from: tagPath(session.originalTag),
            to: tagPath(session.draftTag),
          })
        : t('timeline.retag.choose')
      : null)
  if (!status) return null
  return (
    <span
      role={error ? 'alert' : 'status'}
      title={status}
      className={`max-w-72 truncate text-[10px] me-2 ${error ? 'text-destructive' : 'text-cyan-400'}`}
    >
      {status}
    </span>
  )
}

export function TimelineRetagControl() {
  const { t } = useTranslation()
  const session = useAnnotationRetagStore(state => state.session)
  const annotation = useAnnotationStore(state =>
    state.annotations.find(a => a.id === state.selectedAnnotationId)
  )
  const loading = useAnnotationStore(state => state.isLoading)
  const edit = useCodeWindowStore(state => state.isEditMode)
  const hasTags = useCodeWindowStore(state =>
    state.layout?.buttons.some(b => codeButtonTag(b) !== null)
  )
  const busy = useCodeWindowBridgeStore(state => state.busy)
  const project = useProjectStore(state => state.currentProject)
  if (!annotation && !session) return null
  const saving = session?.phase === 'saving'
  const available =
    !!project &&
    annotation?.projectId === project.id &&
    annotation?.endFrame !== null &&
    hasTags &&
    !edit &&
    !loading &&
    !busy
  const label = saving
    ? t('timeline.retag.saving')
    : session
      ? t('timeline.retag.save')
      : available
        ? t('timeline.retag.change')
        : t('timeline.retag.unavailable')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={!session && !available ? 0 : undefined}
          aria-label={!session && !available ? label : undefined}
        >
          <Button
            variant="ghost"
            size="icon"
            className={`h-6 w-6 ${session ? 'text-cyan-400 bg-cyan-400/10' : ''}`}
            aria-label={label}
            aria-pressed={!!session}
            disabled={saving || (!session && !available)}
            onKeyDown={e => {
              if (
                e.key === 'Enter' &&
                (e.repeat ||
                  e.nativeEvent.isComposing ||
                  e.ctrlKey ||
                  e.metaKey ||
                  e.altKey ||
                  e.shiftKey)
              )
                e.preventDefault()
            }}
            onClick={() => {
              void activateTimelineRetag()
            }}
          >
            {saving ? (
              <LoaderCircle className="h-3 w-3 animate-spin motion-reduce:animate-none" />
            ) : (
              <ArrowLeftRight className="h-3 w-3" />
            )}
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}
