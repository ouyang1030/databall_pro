import { useState } from 'react'
import { Check, CornerDownRight, ListFilter, Minus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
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
import {
  sameChoice,
  toggledChoice,
  type QualifierOptionGroup,
} from '../utils/qualifierFilter'
import { codePathText, sourceName } from '../utils/filterText'
import {
  codeState,
  filterCount,
  NO_FILTER,
  toggledCode,
  type CodeNode,
  type TimelineFilter,
} from '../utils/timelineFilter'

interface TimelineFilterMenuProps {
  codes: CodeNode[]
  qualifiers: QualifierOptionGroup[]
  filter: TimelineFilter
  /** How many annotations pass the filter, and of how many. */
  shown: number
  total: number
  onChange: (filter: TimelineFilter) => void
}

/** Every word typed must occur; equal scores keep the list's order. */
const matchWords = (_value: string, search: string, keywords?: string[]) => {
  const text = (keywords ?? []).join(' ').toLowerCase()
  return search
    .toLowerCase()
    .split(/\s+/)
    .every(word => text.includes(word))
    ? 1
    : 0
}

function StateIcon({ state }: { state: 'on' | 'off' | 'partial' }) {
  const Icon = state === 'partial' ? Minus : Check
  return (
    <Icon
      className={cn('h-3 w-3', state === 'off' && 'opacity-0')}
      aria-hidden="true"
    />
  )
}

/**
 * The Timeline header's find and filter control. A typed number goes to that
 * frame; anything else searches the codes, qualifiers and conditions that
 * narrow the annotations. The badge counts the choices.
 */
export function TimelineFilterMenu({
  codes,
  qualifiers,
  filter,
  shown,
  total,
  onChange,
}: TimelineFilterMenuProps) {
  const { t } = useTranslation()
  const isVideoLoaded = usePlaybackStore(state => state.isVideoLoaded)
  const totalFrames = usePlaybackStore(state => state.totalFrames)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')

  const label = t('timeline.filter.label')
  const count = filterCount(filter)
  const active = count > 0
  const canSeek = isVideoLoaded && totalFrames > 0
  const lastFrame = totalFrames - 1
  const typed = query.trim()
  const frame = canSeek && /^\d+$/.test(typed) ? Number(typed) : null
  const sources = [...new Set(codes.map(node => node.source))]
  const onlyOwn = sources.every(source => source === null)
  const none = t('timeline.filter.none')

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) setQuery('')
  }
  const goToFrame = () => {
    if (frame === null || frame > lastFrame) return
    usePlaybackStore.getState().seekToFrame(frame)
    handleOpenChange(false)
  }

  const codeItems = (nodes: CodeNode[], depth: number): React.ReactNode[] =>
    nodes.flatMap(node => {
      const state = codeState(node, filter.codes)
      const path = codePathText(node.path, t)
      return [
        <CommandItem
          key={JSON.stringify([node.source, node.path])}
          value={JSON.stringify(['code', node.source, node.path])}
          keywords={[path]}
          data-chosen={state === 'off' ? undefined : state}
          onSelect={() =>
            onChange({
              ...filter,
              codes: toggledCode(filter.codes, node, codes),
            })
          }
          className="text-xs"
          // Search results stand without their parents: they name them.
          style={
            typed ? undefined : { paddingInlineStart: `${8 + depth * 14}px` }
          }
        >
          <StateIcon state={state} />
          <span className="truncate" title={path}>
            {typed ? path : codePathText(node.path.slice(-1), t)}
          </span>
        </CommandItem>,
        ...codeItems(node.children, depth + 1),
      ]
    })

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <span className="relative inline-flex">
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  'h-6 w-6',
                  active && 'bg-primary/15 text-primary',
                  open && 'bg-accent text-accent-foreground dark:bg-accent/50'
                )}
                aria-label={
                  active
                    ? `${label} · ${t('timeline.filter.count', { count })}`
                    : label
                }
                aria-pressed={active}
                disabled={!canSeek && total === 0 && !active}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
                }}
              >
                <ListFilter className="h-3 w-3" aria-hidden="true" />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          {!open && <TooltipContent>{label}</TooltipContent>}
        </Tooltip>
        {active && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-1 -end-1 z-10 h-3.5 min-w-3.5 rounded-full bg-primary px-0.5 text-center text-[9px] leading-[14px] font-medium text-primary-foreground"
          >
            {count > 99 ? '99+' : count}
          </span>
        )}
      </span>
      <PopoverContent
        align="end"
        className="w-72 p-0"
        // Leave focus on the page: Space then plays the video.
        onCloseAutoFocus={e => e.preventDefault()}
      >
        <Command filter={matchWords}>
          <CommandInput
            aria-label={label}
            value={query}
            onValueChange={setQuery}
            placeholder={
              canSeek
                ? t('timeline.filter.searchOrFrame')
                : t('timeline.filter.search')
            }
            className="h-8 text-xs"
          />
          <CommandList className="max-h-72">
            {frame !== null ? (
              <CommandGroup forceMount>
                <CommandItem
                  value="frame"
                  disabled={frame > lastFrame}
                  onSelect={goToFrame}
                  className="text-xs"
                >
                  <CornerDownRight className="h-3 w-3" aria-hidden="true" />
                  {frame > lastFrame
                    ? t('timeline.filter.outOfRange', { last: lastFrame })
                    : t('timeline.filter.goToFrame', { frame })}
                </CommandItem>
              </CommandGroup>
            ) : (
              <CommandEmpty className="px-2 py-4 text-center text-xs text-muted-foreground">
                {typed
                  ? t('timeline.filter.noResults')
                  : t('timeline.filter.empty')}
              </CommandEmpty>
            )}
            {sources.map(source => (
              <CommandGroup
                key={source ?? 'own'}
                heading={
                  onlyOwn ? t('timeline.filter.codes') : sourceName(source, t)
                }
              >
                {codeItems(
                  codes.filter(node => node.source === source),
                  0
                )}
              </CommandGroup>
            ))}
            {qualifiers.map(({ group, texts }) => {
              const groupName = group ?? t('qualifiers.ungrouped')
              return (
                <CommandGroup
                  key={JSON.stringify(group)}
                  heading={`${t('qualifiers.title')} · ${groupName}`}
                >
                  {[...texts, null].map(text => {
                    const choice = { group, text }
                    const chosen = filter.qualifiers.some(c =>
                      sameChoice(c, choice)
                    )
                    return (
                      <CommandItem
                        key={JSON.stringify(text)}
                        value={JSON.stringify(['qualifier', group, text])}
                        keywords={[groupName, text ?? none]}
                        data-chosen={chosen ? 'on' : undefined}
                        onSelect={() =>
                          onChange({
                            ...filter,
                            qualifiers: toggledChoice(
                              filter.qualifiers,
                              choice
                            ),
                          })
                        }
                        className="text-xs"
                      >
                        <StateIcon state={chosen ? 'on' : 'off'} />
                        <span
                          className={cn(
                            'truncate',
                            text === null && 'text-muted-foreground'
                          )}
                        >
                          {text ?? none}
                        </span>
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              )
            })}
            {(total > 0 || active) && (
              <CommandGroup heading={t('timeline.filter.other')}>
                {(['hasNotes', 'openEnded'] as const).map(flag => (
                  <CommandItem
                    key={flag}
                    value={flag}
                    keywords={[t(`timeline.filter.${flag}`)]}
                    data-chosen={filter[flag] ? 'on' : undefined}
                    onSelect={() =>
                      onChange({ ...filter, [flag]: !filter[flag] })
                    }
                    className="text-xs"
                  >
                    <StateIcon state={filter[flag] ? 'on' : 'off'} />
                    {t(`timeline.filter.${flag}`)}
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
          {(total > 0 || active) && (
            <div className="flex items-center justify-between border-t border-border p-1 ps-2 text-xs text-muted-foreground">
              <span>{t('timeline.filter.shown', { shown, total })}</span>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                disabled={!active}
                onClick={() => onChange(NO_FILTER)}
              >
                {t('timeline.filter.clear')}
              </Button>
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  )
}
