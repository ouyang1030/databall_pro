import { useState } from 'react'
import { Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { usePlaybackStore } from '@/shared/stores/playbackStore'

/** Timeline header control: type a frame number, Enter moves the playhead there. */
export function TimelineSeekControl() {
  const { t } = useTranslation()
  const isVideoLoaded = usePlaybackStore(state => state.isVideoLoaded)
  const totalFrames = usePlaybackStore(state => state.totalFrames)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  const lastFrame = totalFrames - 1
  const text = query.trim()
  const frame = /^\d+$/.test(text) ? Number(text) : null
  const error = !text
    ? null
    : frame === null
      ? t('timeline.seek.invalid')
      : frame > lastFrame
        ? t('timeline.seek.outOfRange', { last: lastFrame })
        : null
  const label = t('timeline.seek.open')

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) setQuery('')
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (frame === null || error) return
    usePlaybackStore.getState().seekToFrame(frame)
    handleOpenChange(false)
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className={cn(
                'h-6 w-6',
                open && 'bg-accent text-accent-foreground dark:bg-accent/50'
              )}
              aria-label={label}
              disabled={!isVideoLoaded || totalFrames <= 0}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
              }}
            >
              <Search className="h-3 w-3" aria-hidden="true" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        {!open && <TooltipContent>{label}</TooltipContent>}
      </Tooltip>
      <PopoverContent
        align="end"
        className="w-56 p-2"
        // Leave focus on the page, not the trigger: Space then plays the
        // video instead of reopening this popover.
        onCloseAutoFocus={e => e.preventDefault()}
      >
        <Input
          aria-label={label}
          aria-invalid={!!error}
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          value={query}
          placeholder={t('timeline.seek.placeholder', { last: lastFrame })}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          className="h-7 font-mono text-xs"
        />
        {error && (
          <p role="alert" className="mt-1 text-[10px] text-destructive">
            {error}
          </p>
        )}
      </PopoverContent>
    </Popover>
  )
}
