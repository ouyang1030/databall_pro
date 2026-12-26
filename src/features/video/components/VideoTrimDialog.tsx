/**
 * VideoTrimDialog Component
 *
 * Dialog for trimming video clips with visual in/out point selection.
 */
import { useState, useEffect, useRef } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/ui/slider'
import { Checkbox } from '@/components/ui/checkbox'
import { Scissors, Play, Pause, SkipBack, SkipForward } from 'lucide-react'
import { basename, dirname, extname, join } from '@tauri-apps/api/path'
import { useTranslation } from 'react-i18next'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import {
  captureProjectGuard,
  useProjectStore,
} from '@/shared/stores/projectStore'
import { useCodeWindowBridgeStore } from '@/shared/stores/codeWindowBridgeStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { commands } from '@/lib/tauri-bindings'
import { toast } from 'sonner'
import { logger } from '@/lib/logger'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'

interface VideoTrimDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** Single labeled `MM:SS.mmm` input + "Set" button — used twice (In / Out). */
function TimecodeField({
  label,
  value,
  onChange,
  onBlur,
  onSetCurrent,
  setLabel,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  onBlur: () => void
  onSetCurrent: () => void
  setLabel: string
}) {
  return (
    <div className="space-y-2">
      <Label className="text-xs text-muted-foreground">{label}</Label>
      <div className="flex gap-2">
        <Input
          value={value}
          onChange={e => onChange(e.target.value)}
          onBlur={onBlur}
          className="font-mono text-sm"
          placeholder="00:00:00.000"
        />
        <Button variant="outline" size="sm" onClick={onSetCurrent}>
          {setLabel}
        </Button>
      </div>
    </div>
  )
}

// Helper to format seconds to timecode (HH:MM:SS.mmm)
function formatTimecode(seconds: number): string {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  const ms = Math.floor((seconds % 1) * 1000)
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}.${ms.toString().padStart(3, '0')}`
}

// Helper to parse timecode to seconds
function parseTimecode(timecode: string): number | null {
  const match = timecode.match(/^(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?$/)
  if (!match) return null
  const h = match[1] ?? '0'
  const m = match[2] ?? '0'
  const s = match[3] ?? '0'
  const ms = match[4] ?? '0'
  return (
    parseInt(h) * 3600 +
    parseInt(m) * 60 +
    parseInt(s) +
    parseInt(ms.padEnd(3, '0')) / 1000
  )
}

function annotationRisk(state: ReturnType<typeof useAnnotationStore.getState>) {
  return state.annotations.length > 0 || state.isLoading || !!state.error
}

function trackingRisk(state: ReturnType<typeof useTrackingStore.getState>) {
  return (
    state.hasData ||
    state.syncOffset !== 0 ||
    state.driftRate !== 1 ||
    state.isLoading ||
    state.isImporting ||
    !!state.error
  )
}

export function VideoTrimDialog({ open, onOpenChange }: VideoTrimDialogProps) {
  const { t } = useTranslation()
  const videoRef = useRef<HTMLVideoElement>(null)
  const currentProject = useProjectStore(state => state.currentProject)
  // Annotations are frame numbers and tracking sync is an offset on this
  // video's timeline. A replacement starting at the in point would shift the
  // video under all of them, and nothing moves them along; a copy is safe.
  const hasAnnotations = useAnnotationStore(annotationRisk)
  const hasTracking = useTrackingStore(trackingRisk)
  const writingTag = useCodeWindowBridgeStore(state => state.busy)
  const isMp4 =
    currentProject?.videoPath?.toLowerCase().endsWith('.mp4') ?? false
  const canOverwrite = isMp4 && !hasAnnotations && !hasTracking && !writingTag
  const overwriteReason = isMp4
    ? t('video.trim.overwriteUnavailable')
    : t('video.trim.mp4Only')

  const [inPoint, setInPoint] = useState(0)
  const [outPoint, setOutPoint] = useState(0)
  const [sourceDuration, setSourceDuration] = useState(0)
  const [inTimecode, setInTimecode] = useState('00:00:00.000')
  const [outTimecode, setOutTimecode] = useState('00:00:00.000')
  const [isPlaying, setIsPlaying] = useState(false)
  const [previewTime, setPreviewTime] = useState(0)
  const [isTrimming, setIsTrimming] = useState(false)
  const [overwriteOriginal, setOverwriteOriginal] = useState(false)
  const [videoSrc, setVideoSrc] = useState<string | null>(null)
  const pendingSeekRef = useRef<number | null>(null)
  const initializedVideoRef = useRef<string | null>(null)

  const videoPath = currentProject?.videoPath
  const epoch = useProjectStore(state => state.projectEpoch)
  useEffect(() => {
    setOverwriteOriginal(false)
  }, [open, videoPath, epoch])

  // Resolve the source through the local media server, the same way
  // VideoPanel does. `convertFileSrc` hands the webview a whole match video
  // over the asset protocol, which has no Range support to stream gigabytes
  // with; the element then never decodes a frame and the preview stays black.
  useEffect(() => {
    if (!open || !videoPath) {
      setVideoSrc(null)
      pendingSeekRef.current = null
      return
    }

    let active = true
    const resolveUrl = async () => {
      try {
        const result = await commands.getMediaUrl(videoPath)
        if (!active) return
        if (result.status === 'ok') {
          setVideoSrc(result.data)
        } else {
          logger.error('Failed to convert trim source path to HTTP URL', {
            error: result.error,
            path: videoPath,
          })
          setVideoSrc(null)
        }
      } catch (err) {
        logger.error('Failed to resolve trim source URL', { error: err })
        if (active) setVideoSrc(null)
      }
    }

    resolveUrl()

    return () => {
      active = false
    }
  }, [open, videoPath])

  // Sample the main playhead once per open. Subscribing to currentFrame here
  // used to reset the user's in/out edits on every frame while the main video
  // continued playing behind the dialog.
  useEffect(() => {
    if (!open) {
      initializedVideoRef.current = null
      return
    }
    if (!videoPath || initializedVideoRef.current === videoPath) return

    initializedVideoRef.current = videoPath
    const playback = usePlaybackStore.getState()
    const sampledIn = presentationTimeOfFrame(
      playback.frameIndex,
      playback.currentFrame
    )
    const initialOut = playback.duration
    const initialIn =
      initialOut > 0
        ? Math.min(sampledIn, Math.max(0, initialOut - 0.1))
        : Math.max(0, sampledIn)
    setInPoint(initialIn)
    setOutPoint(initialOut)
    setSourceDuration(initialOut)
    setInTimecode(formatTimecode(initialIn))
    setOutTimecode(formatTimecode(initialOut))
    setPreviewTime(initialIn)
    setIsPlaying(false)
  }, [open, videoPath])

  // Sync video preview time. Assigning `currentTime` before the element has
  // metadata is silently dropped, so hold the target and replay it below.
  useEffect(() => {
    if (isPlaying) return
    const video = videoRef.current

    if (video && video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      video.currentTime = previewTime
      return
    }

    // Also covers the element not being mounted yet: the dialog opens on the
    // main playhead, and the URL it needs resolves a tick later.
    pendingSeekRef.current = previewTime
  }, [previewTime, isPlaying, open, videoSrc])

  const handleLoadedMetadata = () => {
    const video = videoRef.current
    if (!video) return

    if (Number.isFinite(video.duration)) {
      setSourceDuration(video.duration)
      if (outPoint <= 0) {
        setOutPoint(video.duration)
        setOutTimecode(formatTimecode(video.duration))
      }
    }

    const pending = pendingSeekRef.current
    if (pending === null) return
    pendingSeekRef.current = null
    video.currentTime = pending
  }

  const handleTimeUpdate = () => {
    const video = videoRef.current
    if (!video) return

    setPreviewTime(video.currentTime)
    if (video.currentTime >= outPoint) {
      video.currentTime = inPoint
    }
  }

  const handleInPointChange = (value: number) => {
    const newIn = Math.min(value, outPoint - 0.1)
    setInPoint(newIn)
    setInTimecode(formatTimecode(newIn))
    setPreviewTime(newIn)
  }

  const handleOutPointChange = (value: number) => {
    const newOut = Math.max(value, inPoint + 0.1)
    setOutPoint(newOut)
    setOutTimecode(formatTimecode(newOut))
  }

  const handleInTimecodeBlur = () => {
    const seconds = parseTimecode(inTimecode)
    if (seconds !== null && seconds >= 0 && seconds < outPoint) {
      setInPoint(seconds)
      setPreviewTime(seconds)
    } else {
      setInTimecode(formatTimecode(inPoint))
    }
  }

  const handleOutTimecodeBlur = () => {
    const seconds = parseTimecode(outTimecode)
    if (seconds !== null && seconds > inPoint && seconds <= sourceDuration) {
      setOutPoint(seconds)
    } else {
      setOutTimecode(formatTimecode(outPoint))
    }
  }

  const setInPointToCurrent = () => {
    handleInPointChange(previewTime)
  }

  const setOutPointToCurrent = () => {
    handleOutPointChange(previewTime)
  }

  const togglePlayPause = () => {
    const video = videoRef.current
    if (!video) return

    if (video.paused) {
      video.currentTime = inPoint
      video.play().catch(error => {
        if (error?.name !== 'AbortError') {
          logger.error('Failed to play trim preview', { error })
          toast.error(t('video.trim.previewPlayFailed'))
        }
      })
    } else {
      video.pause()
    }
  }

  const handleTrim = async () => {
    if (!currentProject?.videoPath) return

    setIsTrimming(true)
    try {
      const inputPath = currentProject.videoPath
      const inProject = captureProjectGuard()
      const revision = usePlaybackStore.getState().videoRevision
      const sameVideo = () =>
        inProject() &&
        useProjectStore.getState().currentProject?.videoPath === inputPath &&
        usePlaybackStore.getState().videoRevision === revision
      const dir = await dirname(inputPath)
      const extension = await extname(inputPath)
      const fileName = await basename(inputPath)
      const dottedExtension = extension ? `.${extension}` : ''
      const baseName =
        dottedExtension && fileName.endsWith(dottedExtension)
          ? fileName.slice(0, -dottedExtension.length)
          : fileName
      const overwrite = overwriteOriginal && canOverwrite
      const outputPath = await join(
        dir,
        `${baseName}_trimmed_${Date.now()}.mp4`
      )

      const result = await commands.trimVideo(
        inputPath,
        inPoint,
        outPoint,
        outputPath
      )

      if (result.status === 'ok') {
        // A tag, a completed load or a project switch can invalidate the
        // original choice during encoding. Keep the finished copy in that case.
        if (
          overwrite &&
          (!sameVideo() ||
            annotationRisk(useAnnotationStore.getState()) ||
            trackingRisk(useTrackingStore.getState()) ||
            useCodeWindowBridgeStore.getState().busy)
        ) {
          toast.error(t('video.trim.replaceFailed'), {
            description: t('video.trim.temporarySaved', { path: outputPath }),
          })
          return
        }
        if (overwrite) {
          const replaceResult = await commands.replaceFile(
            outputPath,
            inputPath
          )
          if (replaceResult.status === 'error') {
            logger.error('Failed to replace original video after trim', {
              error: replaceResult.error,
              temporaryPath: outputPath,
            })
            toast.error(t('video.trim.replaceFailed'), {
              description: t('video.trim.temporarySaved', {
                path: outputPath,
              }),
            })
            return
          }
          if (sameVideo()) usePlaybackStore.getState().refreshVideoSource()
          toast.success(t('video.trim.replaced'))
        } else {
          toast.success(t('video.trim.saved'), {
            description: t('video.trim.savedTo', { path: result.data }),
          })
        }
        onOpenChange(false)
      } else {
        throw new Error(result.error?.message || 'Unknown error')
      }
    } catch (err) {
      logger.error('Failed to trim video', { error: err })
      toast.error(t('video.trim.failed'), {
        description:
          err instanceof Error ? err.message : t('video.panel.unknownError'),
      })
    } finally {
      setIsTrimming(false)
    }
  }

  const trimDuration = outPoint - inPoint

  return (
    <Dialog open={open} onOpenChange={isTrimming ? undefined : onOpenChange}>
      <DialogContent className="max-w-2xl" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Scissors className="h-5 w-5" />
            {t('video.trim.title')}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="relative bg-black rounded-lg overflow-hidden aspect-video">
            {videoSrc && (
              <video
                ref={videoRef}
                src={videoSrc}
                className="w-full h-full object-contain"
                preload="auto"
                muted
                playsInline
                onLoadedMetadata={handleLoadedMetadata}
                onTimeUpdate={handleTimeUpdate}
                onPlay={() => setIsPlaying(true)}
                onPause={() => setIsPlaying(false)}
              />
            )}
            <div className="absolute bottom-2 left-1/2 -translate-x-1/2 flex items-center gap-2 bg-black/60 rounded px-2 py-1">
              <Button
                size="icon"
                variant="ghost"
                className="h-6 w-6 text-white"
                onClick={() => setPreviewTime(Math.max(0, previewTime - 1))}
              >
                <SkipBack className="h-3 w-3" />
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-6 w-6 text-white"
                onClick={togglePlayPause}
              >
                {isPlaying ? (
                  <Pause className="h-3 w-3" />
                ) : (
                  <Play className="h-3 w-3" />
                )}
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-6 w-6 text-white"
                onClick={() =>
                  setPreviewTime(Math.min(sourceDuration, previewTime + 1))
                }
              >
                <SkipForward className="h-3 w-3" />
              </Button>
              <span className="text-xs text-white font-mono">
                {formatTimecode(previewTime)}
              </span>
            </div>
          </div>

          {/* Timeline Slider */}
          <div className="space-y-2">
            <div className="relative h-8 bg-panel-raised rounded">
              {/* Trim range highlight */}
              <div
                className="absolute top-0 h-full bg-blue-500/30 rounded"
                style={{
                  left: `${(inPoint / (sourceDuration || 1)) * 100}%`,
                  width: `${((outPoint - inPoint) / (sourceDuration || 1)) * 100}%`,
                }}
              />
              {/* Current position indicator */}
              <div
                className="absolute top-0 w-0.5 h-full bg-red-500"
                style={{
                  left: `${(previewTime / (sourceDuration || 1)) * 100}%`,
                }}
              />
              {/* Slider for scrubbing */}
              <Slider
                value={[previewTime]}
                min={0}
                max={sourceDuration || 1}
                step={0.001}
                onValueChange={vals => setPreviewTime(vals[0] ?? 0)}
                className="absolute inset-0 opacity-0 cursor-pointer"
              />
            </div>

            <div className="flex justify-between">
              <Slider
                value={[inPoint]}
                min={0}
                max={sourceDuration || 1}
                step={0.001}
                onValueChange={vals => handleInPointChange(vals[0] ?? 0)}
                className="w-1/3"
              />
              <Slider
                value={[outPoint]}
                min={0}
                max={sourceDuration || 1}
                step={0.001}
                onValueChange={vals => handleOutPointChange(vals[0] ?? 0)}
                className="w-1/3"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <TimecodeField
              label={t('video.trim.inPoint')}
              value={inTimecode}
              onChange={setInTimecode}
              onBlur={handleInTimecodeBlur}
              onSetCurrent={setInPointToCurrent}
              setLabel={t('video.trim.set')}
            />
            <TimecodeField
              label={t('video.trim.outPoint')}
              value={outTimecode}
              onChange={setOutTimecode}
              onBlur={handleOutTimecodeBlur}
              onSetCurrent={setOutPointToCurrent}
              setLabel={t('video.trim.set')}
            />
          </div>

          <div className="text-center text-sm text-muted-foreground">
            {t('video.trim.duration')}{' '}
            <span className="font-mono text-foreground">
              {formatTimecode(trimDuration)}
            </span>
          </div>

          {/* Overwrite option */}
          <div title={canOverwrite ? undefined : overwriteReason}>
            <div className="flex items-center space-x-2">
              <Checkbox
                id="overwrite"
                checked={overwriteOriginal && canOverwrite}
                disabled={!canOverwrite || isTrimming}
                aria-describedby={
                  canOverwrite ? undefined : 'overwrite-unavailable'
                }
                onCheckedChange={checked =>
                  setOverwriteOriginal(checked === true)
                }
              />
              <Label
                htmlFor="overwrite"
                className="text-sm text-muted-foreground cursor-pointer"
              >
                {t('video.trim.overwrite')}
              </Label>
            </div>
            {!canOverwrite && (
              <p id="overwrite-unavailable" className="sr-only">
                {overwriteReason}
              </p>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            disabled={isTrimming}
            onClick={() => onOpenChange(false)}
          >
            {t('common.cancel')}
          </Button>
          <Button
            onClick={handleTrim}
            disabled={isTrimming || trimDuration <= 0}
          >
            {isTrimming ? t('video.trim.trimming') : t('video.trim.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
