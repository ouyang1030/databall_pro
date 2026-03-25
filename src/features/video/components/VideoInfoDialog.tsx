import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

interface VideoInfo {
  width: number
  height: number
  duration: number
  currentTime: number
  fps: number
  videoPath: string
}

interface VideoInfoDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  videoInfo: VideoInfo | null
}

/**
 * Dialog to display video metadata
 */
export function VideoInfoDialog({
  open,
  onOpenChange,
  videoInfo,
}: VideoInfoDialogProps) {
  if (!videoInfo) return null

  const formatDuration = (seconds: number) => {
    const h = Math.floor(seconds / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    const s = Math.floor(seconds % 60)
    return h > 0
      ? `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
      : `${m}:${s.toString().padStart(2, '0')}`
  }

  const rows = [
    { label: 'Resolution', value: `${videoInfo.width} × ${videoInfo.height}` },
    { label: 'Duration', value: formatDuration(videoInfo.duration) },
    { label: 'Frame Rate', value: `${videoInfo.fps} fps` },
    {
      label: 'Total Frames',
      value: Math.round(videoInfo.duration * videoInfo.fps).toLocaleString(),
    },
    { label: 'Current Time', value: formatDuration(videoInfo.currentTime) },
    { label: 'File Path', value: videoInfo.videoPath },
  ]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Video Information</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {rows.map(row => (
            <div
              key={row.label}
              className="flex justify-between border-b border-zinc-800 pb-2"
            >
              <span className="text-zinc-400">{row.label}</span>
              <span
                className="text-zinc-100 font-mono text-right max-w-[60%] truncate"
                title={row.value}
              >
                {row.value}
              </span>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
