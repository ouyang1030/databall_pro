import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { listen } from '@tauri-apps/api/event'
import { save } from '@tauri-apps/plugin-dialog'
import { Loader2, Video } from 'lucide-react'
import { toast } from 'sonner'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Progress } from '@/components/ui/progress'
import type { Annotation } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { commands, type Project } from '@/lib/tauri-bindings'
import { useAsyncListener } from '@/hooks/useAsyncListener'
import { POINT_SPAN_SEC } from '@/features/timeline/utils/clipPlaylist'
import { AdaptiveDialogContent } from '@/shared/components/AdaptiveDialog'
import { Segments } from '@/shared/components/Segments'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useExportGroups } from '../hooks/useExportGroups'
import { useExportSelection } from '../hooks/useExportSelection'
import { annotationText, clockText, spanOf } from '../utils/annotationSelection'
import { focusDialog } from '../utils/focusDialog'
import {
  clipOf,
  mergeOverlaps,
  totalSeconds,
  type VideoClip,
} from '../utils/videoClips'
import { ClipPreview } from './ClipPreview'
import { ExportAnnotations } from './ExportAnnotations'

interface VideoExportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

interface ExportProgress {
  jobId: string
  done: number
  total: number
}

const onExportProgress = (handler: (progress: ExportProgress) => void) =>
  listen<ExportProgress>('video-export-progress', event =>
    handler(event.payload)
  )

const isOpenEnded = (annotation: Annotation) => spanOf(annotation) === 'open'
const rangeText = ({ start, end }: VideoClip) =>
  `${clockText(start)} – ${clockText(end)}`

export function VideoExportDialog({
  open,
  onOpenChange,
}: VideoExportDialogProps) {
  const { t } = useTranslation()
  const project = useProjectStore(state => state.currentProject)
  const [isExporting, setIsExporting] = useState(false)
  return (
    <Dialog open={open} onOpenChange={isExporting ? undefined : onOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={980}
        aria-describedby={undefined}
        className="outline-none"
        onOpenAutoFocus={focusDialog}
        header={
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Video className="size-5" />
              {t('header.videoExport')}
            </DialogTitle>
          </DialogHeader>
        }
      >
        {/* Mounted per opening, project and video, so nothing outlives them. */}
        {open && project && (
          <VideoExport
            key={`${project.id}:${project.videoPath}`}
            project={project}
            isExporting={isExporting}
            onExportingChange={setIsExporting}
            onClose={() => onOpenChange(false)}
          />
        )}
      </AdaptiveDialogContent>
    </Dialog>
  )
}

function VideoExport({
  project,
  isExporting,
  onExportingChange,
  onClose,
}: {
  project: Project
  isExporting: boolean
  onExportingChange: (exporting: boolean) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const selection = useExportSelection(project.id, a => !isOpenEnded(a))
  const duration = usePlaybackStore(state => state.duration)
  const fps = usePlaybackStore(state => state.fps)
  const frameIndex = usePlaybackStore(state => state.frameIndex)
  const [padding, setPadding] = useState({
    before: POINT_SPAN_SEC,
    after: POINT_SPAN_SEC,
  })
  const [isMerging, setIsMerging] = useState(false)
  const [playingId, setPlayingId] = useState<string | null>(null)
  const [progress, setProgress] = useState<ExportProgress | null>(null)
  const [isStopping, setIsStopping] = useState(false)
  const [failed, setFailed] = useState<VideoClip[]>([])
  const video = useRef<HTMLVideoElement>(null)
  const job = useRef<string | null>(null)

  useAsyncListener(
    onExportProgress,
    update => {
      if (update.jobId === job.current) setProgress(update)
    },
    { label: 'the video export’s progress' }
  )
  // Another project or video: what is being cut is of the old one.
  useEffect(
    () => () => {
      if (job.current) void commands.stopVideoExport(job.current)
    },
    []
  )

  const index = frameIndex ?? { fps, count: 0, ptsMs: [] }
  const clipOfId = new Map(
    selection.annotations.flatMap(annotation => {
      const clip = clipOf(annotation, index, duration, padding)
      return clip ? [[annotation.id, clip] as const] : []
    })
  )
  const inVideo = selection.annotations.filter(a => clipOfId.has(a.id))
  const outside = selection.annotations.length - inVideo.length
  const groups = useExportGroups(selection.scope, inVideo, {
    name: t('timeline.filter.openEnded'),
    holds: isOpenEnded,
  })
  const single = selection.chosen.flatMap(a => clipOfId.get(a.id) ?? [])
  const merged = mergeOverlaps(single)
  const clips = isMerging ? merged : single
  const repeated = totalSeconds(single) - totalSeconds(merged)
  /** What plays for an annotation: the clip it is in, or its own if left out. */
  const clipWith = (id: string) =>
    clips.find(clip => clip.annotations.some(a => a.id === id)) ??
    clipOfId.get(id)
  const playing = playingId === null ? undefined : clipWith(playingId)

  const play = (clip: VideoClip | undefined) => {
    const element = video.current
    if (!clip || !element) return
    // Before the video's `play` event, which goes by the clip it is at.
    flushSync(() => setPlayingId(clip.annotations[0]?.id ?? null))
    element.currentTime = clip.start
    // Refused or interrupted: the controls are there to start it.
    element.play().catch(() => undefined)
  }

  const handleExport = async () => {
    video.current?.pause()
    const outputPath = await save({
      defaultPath: `${project.name}_export.mp4`,
      filters: [{ name: t('export.video.filterVideo'), extensions: ['mp4'] }],
    }).catch((error: unknown) => {
      logger.error('Failed to select path', { error })
      toast.error(t('export.pathError'))
      return null
    })
    if (!outputPath) return

    const jobId = crypto.randomUUID()
    job.current = jobId
    setFailed([])
    setIsStopping(false)
    setProgress({ jobId, done: 0, total: clips.length })
    onExportingChange(true)
    try {
      const result = await commands.exportVideoRanges(
        jobId,
        project.videoPath,
        outputPath,
        clips.map(({ start, end }) => ({ startS: start, endS: end }))
      )
      if (result.status === 'error') {
        if (result.error.type !== 'Cancelled')
          throw new Error(result.error.message)
        toast.info(t('export.video.cancelled'))
      } else if (result.data.length > 0) {
        setFailed(result.data.flatMap(position => clips[position] ?? []))
      } else {
        toast.success(t('export.video.exportCompleted'), {
          description: `${t('export.savedTo')} ${outputPath}`,
        })
        onClose()
      }
    } catch (error) {
      logger.error('Video export failed', { error })
      toast.error(t('export.failed'), {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      job.current = null
      setProgress(null)
      onExportingChange(false)
    }
  }

  const stop = () => {
    if (!job.current) return
    setIsStopping(true)
    void commands.stopVideoExport(job.current)
  }

  if (duration <= 0)
    return (
      <p className="p-6 text-center text-sm text-muted-foreground">
        {t('export.unavailable.noVideo')}
      </p>
    )

  const isJoining = progress !== null && progress.done === progress.total
  return (
    // The filter button's count stands out above it.
    <div className="grid min-w-0 gap-4 pt-1.5">
      <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]">
        <div className="grid min-w-0 content-start gap-2">
          <ExportAnnotations
            selection={selection}
            groups={groups}
            timeOf={annotation => {
              const clip = clipOfId.get(annotation.id)
              return clip ? rangeText(clip) : ''
            }}
            lengthOf={annotation => {
              const clip = clipOfId.get(annotation.id)
              return clip
                ? t('export.video.seconds', {
                    value: (clip.end - clip.start).toFixed(1),
                  })
                : ''
            }}
            disabled={isExporting}
            onPlay={annotation => play(clipWith(annotation.id))}
            playing={annotation => !!playing?.annotations.includes(annotation)}
          />
          {outside > 0 && (
            <p className="text-xs text-muted-foreground">
              {t('export.video.outside', { count: outside })}
            </p>
          )}
        </div>
        <div className="grid min-w-0 content-start gap-4">
          <ClipPreview
            video={video}
            videoPath={project.videoPath}
            clips={clips}
            clip={playing ?? clips[0]}
            onPlay={play}
          />
          <fieldset disabled={isExporting} className="grid gap-4 text-sm">
            <div role="group" aria-label={t('export.video.moments')}>
              <p className="mb-1.5 text-xs text-muted-foreground">
                {t('export.video.moments')}
              </p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                {(['before', 'after'] as const).map(side => {
                  // A moment needs something to show.
                  const least = side === 'after' ? 1 : 0
                  return (
                    <label key={side} className="flex items-center gap-1.5">
                      {t(`export.video.${side}`)}
                      <Input
                        type="number"
                        min={least}
                        max={60}
                        className="h-7 w-16"
                        // The text is the user's until they are done with it.
                        defaultValue={POINT_SPAN_SEC}
                        onChange={e => {
                          const seconds = Math.round(e.target.valueAsNumber)
                          if (Number.isNaN(seconds)) return
                          setPadding({
                            ...padding,
                            [side]: Math.min(60, Math.max(least, seconds)),
                          })
                        }}
                        onBlur={e => {
                          e.target.value = String(padding[side])
                        }}
                      />
                    </label>
                  )
                })}
              </div>
            </div>
            <div>
              <p className="mb-1.5 text-xs text-muted-foreground">
                {t('export.video.overlaps')}
              </p>
              <Segments
                name="export-overlaps"
                label={t('export.video.overlaps')}
                value={isMerging ? 'merge' : 'keepEach'}
                options={(['keepEach', 'merge'] as const).map(value => ({
                  value,
                  label: t(`export.video.${value}`),
                }))}
                onChange={value => setIsMerging(value === 'merge')}
              />
              {!isMerging && repeated >= 0.05 && (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {t('export.video.repeated', { seconds: repeated.toFixed(1) })}
                </p>
              )}
              {isMerging && selection.scope === 'playlist' && (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  {t('export.video.mergedOrder')}
                </p>
              )}
            </div>
          </fieldset>
        </div>
      </div>

      {failed.length > 0 && !isExporting && (
        <div
          role="alert"
          className="grid gap-1 rounded-md border border-destructive/50 p-3 text-xs"
        >
          <p className="font-medium text-destructive">
            {t('export.video.failedClips', { count: failed.length })}
          </p>
          <ul className="max-h-24 overflow-y-auto">
            {failed.map(clip => (
              <li key={clip.annotations[0]?.id} className="truncate">
                <span className="font-mono tabular-nums">
                  {rangeText(clip)}
                </span>{' '}
                {clip.annotations.map(annotationText).join(', ')}
              </li>
            ))}
          </ul>
          <Button
            variant="outline"
            size="sm"
            className="h-7 justify-self-start text-xs"
            onClick={() => {
              selection.choose(
                failed.flatMap(clip => clip.annotations),
                false
              )
              setFailed([])
            }}
          >
            {t('export.video.leaveOut')}
          </Button>
        </div>
      )}

      {progress && (
        <div className="grid gap-1" aria-live="polite">
          <p className="text-xs tabular-nums text-muted-foreground">
            {isJoining
              ? t('export.video.merging')
              : t('export.video.cutting', {
                  number: progress.done + 1,
                  total: progress.total,
                })}
          </p>
          <Progress
            value={(progress.done / progress.total) * 100}
            className="h-2"
          />
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <span className="me-auto text-xs tabular-nums text-muted-foreground">
          {t('export.video.summary', {
            count: clips.length,
            length: clockText(totalSeconds(clips)),
          })}
        </span>
        {isExporting && (
          <Button
            variant="outline"
            onClick={stop}
            disabled={isStopping || isJoining}
          >
            {t(isStopping ? 'export.video.stopping' : 'export.video.stop')}
          </Button>
        )}
        <Button
          onClick={handleExport}
          disabled={clips.length === 0 || isExporting}
        >
          {isExporting && <Loader2 className="me-2 size-4 animate-spin" />}
          {t(isExporting ? 'export.exporting' : 'export.exportButton')}
        </Button>
      </div>
    </div>
  )
}
