/**
 * VideoTrimDialog Component
 *
 * Dialog for trimming video clips with visual in/out point selection.
 */
import { useState, useCallback, useEffect, useRef } from 'react'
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
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { convertFileSrc } from '@tauri-apps/api/core'
import { commands } from '@/lib/bindings'
import { toast } from 'sonner'
import { logger } from '@/lib/logger'

interface VideoTrimDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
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

export function VideoTrimDialog({ open, onOpenChange }: VideoTrimDialogProps) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const currentProject = useProjectStore(state => state.currentProject)
  const mainFps = usePlaybackStore(state => state.fps)
  const mainCurrentFrame = usePlaybackStore(state => state.currentFrame)
  const duration = usePlaybackStore(state => state.duration)

  const [inPoint, setInPoint] = useState(0)
  const [outPoint, setOutPoint] = useState(duration || 0)
  const [inTimecode, setInTimecode] = useState('00:00:00.000')
  const [outTimecode, setOutTimecode] = useState('00:00:00.000')
  const [isPlaying, setIsPlaying] = useState(false)
  const [previewTime, setPreviewTime] = useState(0)
  const [isTrimming, setIsTrimming] = useState(false)
  const [overwriteOriginal, setOverwriteOriginal] = useState(false)

  // Initialize in/out points when dialog opens
  useEffect(() => {
    if (open && duration) {
      const initialIn = mainCurrentFrame / (mainFps || 25)
      setInPoint(initialIn)
      setOutPoint(duration)
      setInTimecode(formatTimecode(initialIn))
      setOutTimecode(formatTimecode(duration))
      setPreviewTime(initialIn)
    }
  }, [open, duration, mainCurrentFrame, mainFps])

  // Sync video preview time
  useEffect(() => {
    if (videoRef.current && !isPlaying) {
      videoRef.current.currentTime = previewTime
    }
  }, [previewTime, isPlaying])

  // Update preview time during playback
  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    const handleTimeUpdate = () => {
      setPreviewTime(video.currentTime)
      // Loop within trim range
      if (video.currentTime >= outPoint) {
        video.currentTime = inPoint
      }
    }

    video.addEventListener('timeupdate', handleTimeUpdate)
    return () => video.removeEventListener('timeupdate', handleTimeUpdate)
  }, [inPoint, outPoint])

  const handleInPointChange = useCallback(
    (value: number) => {
      const newIn = Math.min(value, outPoint - 0.1)
      setInPoint(newIn)
      setInTimecode(formatTimecode(newIn))
      setPreviewTime(newIn)
    },
    [outPoint]
  )

  const handleOutPointChange = useCallback(
    (value: number) => {
      const newOut = Math.max(value, inPoint + 0.1)
      setOutPoint(newOut)
      setOutTimecode(formatTimecode(newOut))
    },
    [inPoint]
  )

  const handleInTimecodeBlur = useCallback(() => {
    const seconds = parseTimecode(inTimecode)
    if (seconds !== null && seconds >= 0 && seconds < outPoint) {
      setInPoint(seconds)
      setPreviewTime(seconds)
    } else {
      setInTimecode(formatTimecode(inPoint))
    }
  }, [inTimecode, inPoint, outPoint])

  const handleOutTimecodeBlur = useCallback(() => {
    const seconds = parseTimecode(outTimecode)
    if (seconds !== null && seconds > inPoint && seconds <= (duration || 0)) {
      setOutPoint(seconds)
    } else {
      setOutTimecode(formatTimecode(outPoint))
    }
  }, [outTimecode, inPoint, outPoint, duration])

  const setInPointToCurrent = useCallback(() => {
    handleInPointChange(previewTime)
  }, [previewTime, handleInPointChange])

  const setOutPointToCurrent = useCallback(() => {
    handleOutPointChange(previewTime)
  }, [previewTime, handleOutPointChange])

  const togglePlayPause = useCallback(() => {
    const video = videoRef.current
    if (!video) return

    if (video.paused) {
      video.currentTime = inPoint
      video.play()
      setIsPlaying(true)
    } else {
      video.pause()
      setIsPlaying(false)
    }
  }, [inPoint])

  const handleTrim = useCallback(async () => {
    if (!currentProject?.videoPath) return

    setIsTrimming(true)
    try {
      // Generate output filename in the same directory as source video
      const inputPath = currentProject.videoPath
      const lastSlash = inputPath.lastIndexOf('/')
      const dir = lastSlash >= 0 ? inputPath.substring(0, lastSlash) : '.'
      const fileName =
        lastSlash >= 0 ? inputPath.substring(lastSlash + 1) : inputPath
      const ext = fileName.split('.').pop() || 'mp4'
      const baseName = fileName.replace(/\.[^/.]+$/, '')

      // If overwrite, use temp file first, then replace
      const outputPath = overwriteOriginal
        ? `${dir}/${baseName}_temp_${Date.now()}.${ext}`
        : `${dir}/${baseName}_trimmed_${Date.now()}.${ext}`

      const result = await commands.trimVideo(
        inputPath,
        inPoint,
        outPoint,
        outputPath
      )

      if (result.status === 'ok') {
        if (overwriteOriginal) {
          // Replace original with trimmed
          await commands.replaceFile(outputPath, inputPath)
          toast.success('Original video replaced with trimmed version')
        } else {
          toast.success('Video trimmed successfully', {
            description: `Saved to: ${result.data}`,
          })
        }
        onOpenChange(false)
      } else {
        throw new Error(result.error?.message || 'Unknown error')
      }
    } catch (err) {
      logger.error('Failed to trim video', { error: err })
      toast.error('Failed to trim video', {
        description: err instanceof Error ? err.message : 'Unknown error',
      })
    } finally {
      setIsTrimming(false)
    }
  }, [
    currentProject?.videoPath,
    inPoint,
    outPoint,
    onOpenChange,
    overwriteOriginal,
  ])

  const videoSrc = currentProject?.videoPath
    ? convertFileSrc(currentProject.videoPath)
    : null
  const trimDuration = outPoint - inPoint

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Scissors className="h-5 w-5" />
            Trim Video
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          {/* Video Preview */}
          <div className="relative bg-black rounded-lg overflow-hidden aspect-video">
            {videoSrc && (
              <video
                ref={videoRef}
                src={videoSrc}
                className="w-full h-full object-contain"
                muted
                playsInline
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
                  setPreviewTime(Math.min(duration || 0, previewTime + 1))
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
            <div className="relative h-8 bg-zinc-800 rounded">
              {/* Trim range highlight */}
              <div
                className="absolute top-0 h-full bg-blue-500/30 rounded"
                style={{
                  left: `${(inPoint / (duration || 1)) * 100}%`,
                  width: `${((outPoint - inPoint) / (duration || 1)) * 100}%`,
                }}
              />
              {/* Current position indicator */}
              <div
                className="absolute top-0 w-0.5 h-full bg-red-500"
                style={{ left: `${(previewTime / (duration || 1)) * 100}%` }}
              />
              {/* Slider for scrubbing */}
              <Slider
                value={[previewTime]}
                min={0}
                max={duration || 1}
                step={0.001}
                onValueChange={vals => setPreviewTime(vals[0] ?? 0)}
                className="absolute inset-0 opacity-0 cursor-pointer"
              />
            </div>

            {/* In/Out point handles */}
            <div className="flex justify-between">
              <Slider
                value={[inPoint]}
                min={0}
                max={duration || 1}
                step={0.001}
                onValueChange={vals => handleInPointChange(vals[0] ?? 0)}
                className="w-1/3"
              />
              <Slider
                value={[outPoint]}
                min={0}
                max={duration || 1}
                step={0.001}
                onValueChange={vals => handleOutPointChange(vals[0] ?? 0)}
                className="w-1/3"
              />
            </div>
          </div>

          {/* In/Out Point Controls */}
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label className="text-xs text-zinc-400">In Point</Label>
              <div className="flex gap-2">
                <Input
                  value={inTimecode}
                  onChange={e => setInTimecode(e.target.value)}
                  onBlur={handleInTimecodeBlur}
                  className="font-mono text-sm"
                  placeholder="00:00:00.000"
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={setInPointToCurrent}
                >
                  Set
                </Button>
              </div>
            </div>
            <div className="space-y-2">
              <Label className="text-xs text-zinc-400">Out Point</Label>
              <div className="flex gap-2">
                <Input
                  value={outTimecode}
                  onChange={e => setOutTimecode(e.target.value)}
                  onBlur={handleOutTimecodeBlur}
                  className="font-mono text-sm"
                  placeholder="00:00:00.000"
                />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={setOutPointToCurrent}
                >
                  Set
                </Button>
              </div>
            </div>
          </div>

          {/* Duration info */}
          <div className="text-center text-sm text-zinc-400">
            Trim duration:{' '}
            <span className="font-mono text-zinc-200">
              {formatTimecode(trimDuration)}
            </span>
          </div>

          {/* Overwrite option */}
          <div className="flex items-center space-x-2">
            <Checkbox
              id="overwrite"
              checked={overwriteOriginal}
              onCheckedChange={checked =>
                setOverwriteOriginal(checked === true)
              }
            />
            <Label
              htmlFor="overwrite"
              className="text-sm text-zinc-400 cursor-pointer"
            >
              Overwrite original video
            </Label>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            onClick={handleTrim}
            disabled={isTrimming || trimDuration <= 0}
          >
            {isTrimming ? 'Trimming...' : 'Trim & Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
