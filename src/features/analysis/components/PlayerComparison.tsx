import { useState, type ReactNode } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  Command,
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
import { codePathText, sourceName } from '@/features/timeline/utils/filterText'
import { scopes } from '@/features/timeline/utils/matchTime'
import type {
  CodeChoice,
  CodeNode,
} from '@/features/timeline/utils/timelineFilter'
import { cn } from '@/lib/utils'
import { Segments } from '@/shared/components/Segments'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import type {
  ComparedSide,
  ComparisonKind,
  PlayerComparison,
} from '../hooks/usePlayerComparison'
import {
  matchesPlayer,
  numberedName,
  periodText,
  playerTeam,
  timeText,
  type Period,
  type Player,
} from '../utils/playerComparison'
import { MINUS } from '../utils/stats'
import { ScopeBar } from './ScopeBar'

/** A button that reads as what is chosen, over the list to choose from. */
function Picker({
  label,
  text,
  open,
  onOpenChange,
  children,
}: {
  label: string
  text: string
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  return (
    // Modal in a dialog, whose scroll lock would hold the list otherwise.
    <Popover modal open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-8 max-w-72 gap-1.5 px-2.5 text-xs"
          aria-label={`${label}: ${text}`}
          title={text}
        >
          <span className="truncate">{text}</span>
          <ChevronDown className="size-3 opacity-60" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        className="w-72 p-0 text-xs"
        // On the time chosen; a search takes the focus by itself.
        onOpenAutoFocus={event => {
          const chosen = (
            event.currentTarget as HTMLElement
          ).querySelector<HTMLElement>('[aria-pressed="true"]')
          if (!chosen) return
          event.preventDefault()
          chosen.focus()
        }}
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}

/** Any player of the match, found by name or number. */
function PlayerPicker({
  comparison: { players, isProposed, setPlayer },
  at,
  player,
}: {
  comparison: PlayerComparison
  at: 0 | 1
  player: Player
}) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  // Whom to compare with is the next question, until it is answered.
  const [open, setOpen] = useState(at === 1 && isProposed)
  const [query, setQuery] = useState('')
  const found = players.filter(p => matchesPlayer(p, query))
  const label = t(
    at ? 'analysis.compare.with' : 'analysis.metrics.table.player'
  )
  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) setQuery('')
  }
  return (
    <Picker
      label={label}
      text={numberedName(player)}
      open={open}
      onOpenChange={handleOpenChange}
    >
      <Command label={label} shouldFilter={false} defaultValue={player.key}>
        <CommandInput
          value={query}
          onValueChange={setQuery}
          placeholder={t('analysis.compare.search')}
          className="h-8 text-xs"
        />
        <CommandList className="max-h-72">
          {[...new Set(found.map(p => p.teamId))].map(teamId => {
            const members = found.filter(p => p.teamId === teamId)
            return (
              <CommandGroup
                key={teamId}
                heading={members[0] && playerTeam(members[0], analysis, t)}
              >
                {members.map(p => (
                  <CommandItem
                    key={p.key}
                    value={p.key}
                    disabled={p.isAmbiguous}
                    className="text-xs"
                    onSelect={() => {
                      setPlayer(at, p.key)
                      handleOpenChange(false)
                    }}
                  >
                    <span className="w-5 shrink-0 text-end tabular-nums text-muted-foreground">
                      {p.jersey}
                    </span>{' '}
                    <span className="min-w-0 truncate" title={p.name}>
                      {p.name}
                    </span>{' '}
                    {p.isAmbiguous && (
                      <span className="ms-auto shrink-0 text-muted-foreground">
                        {t('analysis.compare.conflict')}
                      </span>
                    )}
                    {p.key === player.key && (
                      <Check className="ms-auto size-3" aria-hidden="true" />
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            )
          })}
          {found.length === 0 && (
            <p className="px-3 py-4 text-center text-muted-foreground">
              {t('timeline.filter.noResults')}
            </p>
          )}
        </CommandList>
      </Command>
    </Picker>
  )
}

/** The codes one below the other, with how deep each one lies. */
const listed = (
  nodes: CodeNode[],
  depth = 0
): (CodeNode & { depth: number })[] =>
  nodes.flatMap(node => [
    { ...node, depth },
    ...listed(node.children, depth + 1),
  ])
const codeKey = ({ source, path }: CodeChoice) => JSON.stringify([source, path])

/** A time of the match, or annotations: those of the whole match, until a time
 *  is chosen for them too. */
function PeriodPicker({
  comparison: { scope, codes, hasFilter, setPeriod },
  at,
  period,
}: {
  comparison: PlayerComparison
  at: 0 | 1
  period: Period
}) {
  const { t } = useTranslation()
  const { live, shared } = scope
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const label = t(at ? 'analysis.compare.with' : 'analysis.compare.period')
  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) setQuery('')
  }
  const choose = (next: Partial<Period>) => {
    setPeriod(at, { ...period, ...next })
    handleOpenChange(false)
  }
  const words = query.trim().toLowerCase().split(/\s+/)
  const isFound = (text: string) =>
    words.every(word => text.toLowerCase().includes(word))
  const found = listed(codes).filter(({ path }) =>
    isFound(codePathText(path, t))
  )
  const only =
    period.only && period.only !== 'filter'
      ? codeKey(period.only)
      : (period.only ?? 'all')
  const item = (
    key: string,
    text: string,
    choice: Period['only'],
    shown = text,
    depth = 0
  ) => (
    <CommandItem
      key={key}
      value={key}
      className="text-xs"
      style={{ paddingInlineStart: `${8 + depth * 14}px` }}
      onSelect={() =>
        choose(choice ? { only: choice, time: 'all' } : { only: null })
      }
    >
      <Check
        className={cn('size-3', key !== only && 'opacity-0')}
        aria-hidden="true"
      />
      <span className="truncate" title={text}>
        {shown}
      </span>
    </CommandItem>
  )
  const filterText = periodText({ time: 'all', only: 'filter' }, live, t)
  const text = periodText(period, live, t)
  // Annotations that are gone since they were chosen can still be left.
  const hasList = codes.length > 0 || hasFilter || !!period.only
  if (!shared.options.times && !hasList) return <span>{text}</span>
  return (
    <Picker
      label={label}
      text={text}
      open={open}
      onOpenChange={handleOpenChange}
    >
      {shared.options.times && (
        <div
          role="group"
          aria-label={t('analysis.compare.period')}
          className="grid grid-cols-3 gap-1 p-2"
        >
          {scopes.map(time => (
            <button
              key={time}
              type="button"
              aria-pressed={period.time === time}
              className="min-h-7 rounded border border-border px-1 hover:bg-muted aria-pressed:border-primary/40 aria-pressed:bg-primary/15"
              onClick={() => choose({ time })}
            >
              {timeText(time, t)}
            </button>
          ))}
        </div>
      )}
      {hasList && (
        <Command
          label={t('timeline.filter.codes')}
          shouldFilter={false}
          defaultValue={only}
          className="h-auto border-t border-border"
        >
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={t('timeline.filter.codes')}
            className="h-8 text-xs"
          />
          <CommandList className="max-h-60">
            {!query.trim() && (
              <CommandGroup>
                {item('all', t('analysis.compare.unlimited'), null)}
                {hasFilter && item('filter', filterText, 'filter')}
              </CommandGroup>
            )}
            {[...new Set(found.map(({ source }) => source))].map(source => (
              <CommandGroup
                key={source ?? 'own'}
                heading={
                  shared.options.kinds.length > 0
                    ? sourceName(source, t)
                    : undefined
                }
              >
                {found
                  .filter(of => of.source === source)
                  .map(({ path, depth }) =>
                    item(
                      codeKey({ source, path }),
                      codePathText(path, t),
                      { source, path },
                      // Search results stand without what they are under.
                      codePathText(query.trim() ? path : path.slice(-1), t),
                      query.trim() ? 0 : depth
                    )
                  )}
              </CommandGroup>
            ))}
            {found.length === 0 && query.trim() && (
              <p className="px-3 py-4 text-center text-muted-foreground">
                {t('timeline.filter.noResults')}
              </p>
            )}
          </CommandList>
        </Command>
      )}
    </Picker>
  )
}

/** Above a player's result: the project's filter or, of a comparison, all that
 *  is compared; and which of them. */
export function PlayerBar({
  comparison,
  isUnmapped,
}: {
  comparison: PlayerComparison
  /** The annotations' time in the data is unknown. */
  isUnmapped: boolean
}) {
  const { t } = useTranslation()
  const { scope, kind, sides, periods, unavailable, setKind } = comparison
  const versus = (
    <span className="text-muted-foreground">
      {t('analysis.compare.versus')}
    </span>
  )
  const player = (at: 0 | 1) =>
    sides && (
      <PlayerPicker comparison={comparison} at={at} player={sides[at].player} />
    )
  const period = (at: 0 | 1) =>
    periods[at] && (
      <PeriodPicker comparison={comparison} at={at} period={periods[at]} />
    )
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
      <div className="min-w-0 flex-1">
        {kind ? (
          <div className="flex flex-wrap items-center gap-2">
            {player(0)}
            {kind === 'players' && (
              <>
                {versus}
                {player(1)}
              </>
            )}
            <span aria-hidden="true" className="h-4 border-s border-border" />
            {period(0)}
            {kind === 'periods' && (
              <>
                {versus}
                {period(1)}
              </>
            )}
          </div>
        ) : (
          <ScopeBar
            shared={scope.shared}
            range={scope.range}
            isUnmapped={isUnmapped}
          />
        )}
      </div>
      {comparison.hasPlayer && (
        <Segments<ComparisonKind | 'single'>
          name="player-comparison"
          label={t('analysis.compare.start')}
          value={kind ?? 'single'}
          onChange={next => setKind(next === 'single' ? null : next)}
          options={[
            { value: 'single', label: t('analysis.compare.single') },
            {
              value: 'periods',
              label: t('analysis.compare.periods'),
              unavailable: unavailable.periods,
            },
            {
              value: 'players',
              label: t('analysis.compare.players'),
              unavailable: unavailable.players,
            },
          ]}
        />
      )}
    </div>
  )
}

/** `Second − first`, in this order in every language. */
function DifferenceName({
  sides: [first, second],
}: {
  sides: [ComparedSide, ComparedSide]
}) {
  return (
    <span dir="ltr">
      <bdi>{second.name}</bdi> {MINUS} <bdi>{first.name}</bdi>
    </span>
  )
}

/** The heads of a table with a row for each measure: both sides and their
 *  difference. */
export function ComparisonHead({
  sides,
  title,
  notes,
}: {
  sides: [ComparedSide, ComparedSide]
  /** What the rows are of. */
  title?: string
  /** Why a side holds nothing, or less. */
  notes: (string | undefined)[]
}) {
  return (
    <thead>
      <tr className="align-bottom">
        <th scope="col" className="font-normal text-muted-foreground">
          {title}
        </th>
        {sides.map((side, i) => (
          <th key={i} scope="col" title={side.title} className="font-semibold">
            {side.team && (
              <span className="block font-normal text-muted-foreground">
                {side.team}
              </span>
            )}{' '}
            {side.label}
          </th>
        ))}
        <th scope="col" className="font-semibold">
          <DifferenceName sides={sides} />
        </th>
      </tr>
      {notes.some(Boolean) && (
        <tr>
          <td />
          {notes.map((note, i) => (
            <td key={i} className="whitespace-pre-line text-muted-foreground">
              {note && <span role="status">{note}</span>}
            </td>
          ))}
          <td />
        </tr>
      )}
    </thead>
  )
}
