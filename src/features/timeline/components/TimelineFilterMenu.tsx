import { useState } from 'react'
import {
  Check,
  ChevronRight,
  CornerDownRight,
  ListFilter,
  Minus,
} from 'lucide-react'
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
import {
  TEAM_SIDES,
  teamLabel,
} from '@/features/annotation/utils/annotationTeam'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { sameChoice, toggledChoice } from '../utils/qualifierFilter'
import { codePathText, sourceName } from '../utils/filterText'
import type { FilterOptions } from '../hooks/useTimelineFilter'
import {
  chosenSources,
  codeState,
  filterCount,
  NO_FILTER,
  toggledCode,
  type CodeNode,
  type TimelineFilter,
  type TimelineSource,
} from '../utils/timelineFilter'
import { TimeSelect } from './MatchTimeSelect'

interface TimelineFilterMenuProps {
  filter: TimelineFilter
  options: FilterOptions
  /** In a dialog the control has its name, and goes to no frame. */
  inDialog?: boolean
  defaultOpen?: boolean
  /** Opened from elsewhere, not by its own button. */
  forceOpen?: boolean
  onClose?: () => void
  /** Where the focus goes; without it, it stays on the page. */
  onCloseAutoFocus?: (event: Event) => void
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
  filter,
  options,
  inDialog = false,
  defaultOpen = false,
  forceOpen = false,
  onClose,
  // Leave focus on the page: Space then plays the video.
  onCloseAutoFocus = event => event.preventDefault(),
  onChange,
}: TimelineFilterMenuProps) {
  const { codes, qualifiers, shown, total } = options
  const { t } = useTranslation()
  const isVideoLoaded = usePlaybackStore(state => state.isVideoLoaded)
  const totalFrames = usePlaybackStore(state => state.totalFrames)
  const [isOpened, setIsOpened] = useState(defaultOpen)
  const open = isOpened || forceOpen
  const [query, setQuery] = useState('')
  // Codes start closed, so that a long scheme leaves the qualifiers in sight.
  const [expanded, setExpanded] = useState<string[]>([])

  const label = t(inDialog ? 'timeline.filter.change' : 'timeline.filter.label')
  const count = filterCount(filter)
  const active = count > 0
  const canSeek = !inDialog && isVideoLoaded && totalFrames > 0
  const lastFrame = totalFrames - 1
  const typed = query.trim()
  const frame = canSeek && /^\d+$/.test(typed) ? Number(typed) : null
  const codeSources = [...new Set(codes.map(node => node.source))]
  const allSources: TimelineSource[] = [null, ...options.kinds]
  const hasChoices =
    total > 0 || options.kinds.length > 0 || options.times || !!options.teams
  const none = t('timeline.filter.none')

  const handleOpenChange = (next: boolean) => {
    setIsOpened(next)
    if (next) return
    setQuery('')
    onClose?.()
  }
  const toggleSource = (source: TimelineSource) => {
    const next = options.sources.includes(source)
      ? options.sources.filter(other => other !== source)
      : [...options.sources, source]
    onChange({ ...filter, sources: chosenSources(next, options.kinds) })
  }
  const goToFrame = () => {
    if (frame === null || frame > lastFrame) return
    usePlaybackStore.getState().seekToFrame(frame)
    handleOpenChange(false)
  }

  const expand = (key: string, next = !expanded.includes(key)) =>
    setExpanded([...expanded.filter(k => k !== key), ...(next ? [key] : [])])
  /** The arrow along the text opens the highlighted code, the other closes it. */
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (typed || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return
    const key = e.currentTarget.querySelector<HTMLElement>(
      '[data-selected="true"][data-parent]'
    )?.dataset.parent
    if (!key) return
    e.preventDefault()
    const rtl = getComputedStyle(e.currentTarget).direction === 'rtl'
    expand(key, (e.key === 'ArrowRight') !== rtl)
  }

  const codeItems = (nodes: CodeNode[], depth: number): React.ReactNode[] =>
    nodes.flatMap(node => {
      const state = codeState(node, filter.codes)
      const path = codePathText(node.path, t)
      const key = JSON.stringify([node.source, node.path])
      const parent = !typed && node.children.length > 0
      const isOpen = expanded.includes(key)
      return [
        <CommandItem
          key={key}
          data-parent={parent ? key : undefined}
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
          {parent && (
            <span
              aria-hidden="true"
              data-expand
              className="-my-1.5 -me-2 ms-auto flex h-7 w-8 shrink-0 cursor-pointer items-center justify-center"
              onClick={e => {
                e.stopPropagation()
                expand(key)
              }}
            >
              <ChevronRight
                className={cn(
                  'h-3 w-3 transition-transform',
                  isOpen ? 'rotate-90' : 'rtl:rotate-180'
                )}
              />
            </span>
          )}
        </CommandItem>,
        // A search looks below closed codes too.
        ...(typed || isOpen ? codeItems(node.children, depth + 1) : []),
      ]
    })

  return (
    // Modal in a dialog, whose scroll lock would hold the list otherwise.
    <Popover open={open} onOpenChange={handleOpenChange} modal={inDialog}>
      <span className="relative inline-flex">
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                variant={inDialog ? 'outline' : 'ghost'}
                size={inDialog ? 'sm' : 'icon'}
                className={cn(
                  inDialog ? 'h-8 gap-1.5 px-2.5 text-xs' : 'h-6 w-6',
                  active && 'bg-primary/15 text-primary',
                  open && 'bg-accent text-accent-foreground dark:bg-accent/50'
                )}
                aria-label={
                  active
                    ? `${label}, ${t('timeline.filter.count', { count })}`
                    : label
                }
                aria-pressed={active}
                disabled={!canSeek && !hasChoices && !active}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
                }}
              >
                <ListFilter className="h-3 w-3" aria-hidden="true" />
                {inDialog && label}
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          {!open && !inDialog && <TooltipContent>{label}</TooltipContent>}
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
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <Command label={label} filter={matchWords} onKeyDown={handleKeyDown}>
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={
              canSeek
                ? t('timeline.filter.searchOrFrame')
                : t('timeline.filter.search')
            }
            className="h-8 text-xs"
          />
          {(options.kinds.length > 0 || options.teams || options.times) && (
            <div
              className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1.5 border-b border-border px-3 py-2 text-xs text-muted-foreground"
              // These have keys of their own, apart from the list's.
              onKeyDown={e => e.stopPropagation()}
            >
              {options.kinds.length > 0 && (
                <>
                  <span>{t('timeline.filter.sources')}</span>
                  <div
                    role="group"
                    aria-label={t('timeline.filter.sources')}
                    className="flex flex-wrap gap-1"
                  >
                    {allSources.map(source => {
                      const chosen = options.sources.includes(source)
                      return (
                        <button
                          key={source ?? 'own'}
                          type="button"
                          aria-pressed={chosen}
                          // One source stays: none would show nothing.
                          disabled={chosen && options.sources.length === 1}
                          onClick={() => toggleSource(source)}
                          className={cn(
                            'h-6 rounded border border-border px-1.5 text-[11px] hover:text-foreground disabled:pointer-events-none',
                            chosen &&
                              'border-primary/40 bg-primary/15 text-foreground'
                          )}
                        >
                          {sourceName(source, t)}
                        </button>
                      )
                    })}
                  </div>
                </>
              )}
              {options.teams && (
                <>
                  <span>{t('annotation.team.label')}</span>
                  <select
                    className="h-6 min-w-0 justify-self-start truncate rounded border bg-background text-xs"
                    aria-label={t('annotation.team.label')}
                    value={filter.team ?? ''}
                    onChange={e =>
                      onChange({
                        ...filter,
                        team: TEAM_SIDES.find(side => side === e.target.value),
                      })
                    }
                  >
                    <option value="">{t('annotation.team.both')}</option>
                    {TEAM_SIDES.map(side => (
                      <option key={side} value={side}>
                        {teamLabel(t, side, options.teams ?? {})}
                      </option>
                    ))}
                  </select>
                </>
              )}
              {options.times && (
                <>
                  <span>{t('analysis.descriptiveStats.timeScope')}</span>
                  <TimeSelect filter={filter} onChange={onChange} />
                </>
              )}
            </div>
          )}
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
            {codeSources.map(source => (
              <CommandGroup
                key={source ?? 'own'}
                heading={
                  options.kinds.length === 0
                    ? t('timeline.filter.codes')
                    : sourceName(source, t)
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
                  heading={`${t('qualifiers.title')}: ${groupName}`}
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
