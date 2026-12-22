import { useRef, useState, type ComponentProps } from 'react'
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { cn } from '@/lib/utils'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useDataClock } from '../hooks/useDataClock'
import type {
  ComparedSide,
  PlayerComparison,
} from '../hooks/usePlayerComparison'
import {
  matchesPlayer,
  playerTeam,
  type Player,
} from '../utils/playerComparison'
import type { PlayerConditions } from '../utils/playerScopes'
import { MINUS } from '../utils/stats'

interface MenuProps {
  comparison: PlayerComparison
  /** At the head of the second side it changes that one. */
  isHead?: boolean
  /** What the button says. */
  children: string
}

function MenuButton({
  children,
  className,
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button
      variant="outline"
      size="sm"
      className={cn('h-8 gap-1.5 px-2.5 text-xs font-normal', className)}
      {...props}
    >
      {children}
      <ChevronDown className="size-3 opacity-60" aria-hidden="true" />
    </Button>
  )
}

/** The second side's head reads as the side, and is named as what it is. */
const HEAD = 'h-auto min-h-8 text-start font-semibold whitespace-normal'

function MenuItem({
  label,
  note,
  reason,
  onSelect,
}: {
  label: string
  /** What else it does. */
  note?: string
  /** Why it cannot be chosen. It still takes the focus, to be read. */
  reason?: string
  onSelect: () => void
}) {
  return (
    <DropdownMenuItem
      aria-disabled={!!reason}
      className={cn(
        'flex-col items-start gap-0 text-xs',
        reason && 'opacity-60'
      )}
      onSelect={event => (reason ? event.preventDefault() : onSelect())}
    >
      {label}
      {(reason ?? note) && (
        <span className="text-muted-foreground">{reason ?? note}</span>
      )}
    </DropdownMenuItem>
  )
}

/** The same player in two halves, or in any two sets of conditions. */
function PeriodMenu({
  comparison,
  isHead = false,
  hasFrames = false,
  children,
}: MenuProps & { hasFrames?: boolean }) {
  const { t, i18n } = useTranslation()
  const { scope, sides, isHalves, idOf } = comparison
  const { live, shared } = scope
  const isMapped = !!useDataClock().toVideo
  const chosen = useRef<'sides' | 'panel'>(undefined)
  const part = isHead ? 'second' : 'periods'
  const first = isHead ? sides?.[0].conditions : undefined
  /** Keeps `from`, the live conditions where there is none yet. */
  const open = (by: 'filter' | 'frames', from?: PlayerConditions) => {
    chosen.current = 'panel'
    comparison.choose(by, part, from)
  }
  return (
    // Without it the menu reads from the left in every language.
    <DropdownMenu dir={i18n.dir()}>
      <DropdownMenuTrigger asChild>
        <MenuButton
          id={idOf(part)}
          disabled={comparison.player?.isAmbiguous}
          className={isHead ? HEAD : undefined}
          aria-label={
            isHead ? `${t('analysis.compare.with')}: ${children}` : undefined
          }
        >
          {children}
        </MenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-labelledby={idOf(part)}
        align={isHead ? 'start' : 'end'}
        collisionPadding={8}
        className="max-w-72"
        // A panel takes the focus by itself.
        onCloseAutoFocus={event => {
          if (chosen.current) event.preventDefault()
          if (chosen.current === 'sides') comparison.focus('second')
          chosen.current = undefined
        }}
      >
        {first && (
          <MenuItem
            label={t('analysis.compare.change')}
            note={t('analysis.compare.timeline')}
            onSelect={() => open('filter', first)}
          />
        )}
        {!isHalves && (
          <MenuItem
            label={t('analysis.compare.halves')}
            note={t('analysis.compare.halvesNote')}
            reason={
              !shared.options.times
                ? t('analysis.compare.noHalves')
                : live.crop
                  ? t('analysis.compare.hasFrames')
                  : undefined
            }
            onSelect={() => {
              chosen.current = 'sides'
              comparison.compareHalves()
            }}
          />
        )}
        <MenuItem
          label={t(
            isHead ? 'analysis.compare.baseline' : 'analysis.compare.custom'
          )}
          note={t('analysis.compare.customNote')}
          onSelect={() => open('filter')}
        />
        {hasFrames && (
          <MenuItem
            label={`${t('analysis.player.frames')}…`}
            reason={isMapped ? undefined : t('analysis.explorer.noClock')}
            onSelect={() => open('frames', first)}
          />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Another player of the match, found by name or number. */
function PlayerPicker({ comparison, isHead = false, children }: MenuProps) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const isDone = useRef(false)
  const { player, players, sides, kind, idOf } = comparison
  const { filter, change } = comparison.scope.shared
  const isCurrent = (p: Player) => p.key === player?.key
  const listed = players.filter(
    p => isCurrent(p) || !filter.team || p.side === filter.team
  )
  const peer =
    kind === 'players'
      ? listed.find(p => p.key === sides?.[1].player.key)?.key
      : undefined
  const found = listed.filter(p => matchesPlayer(p, query))
  /** Why this one cannot be chosen. */
  const noteOf = (p: Player) =>
    isCurrent(p)
      ? t('analysis.compare.current')
      : p.isAmbiguous
        ? t('analysis.compare.conflict')
        : undefined
  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) setQuery('')
  }
  const label = isHead
    ? `${t('analysis.compare.with')}: ${children}`
    : t('analysis.compare.players')
  return (
    // Modal in a dialog, whose scroll lock would hold the list otherwise.
    <Popover modal open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <MenuButton
          id={idOf(isHead ? 'second' : 'players')}
          disabled={player?.isAmbiguous}
          className={isHead ? HEAD : undefined}
          aria-label={label}
        >
          {children}
        </MenuButton>
      </PopoverTrigger>
      <PopoverContent
        align={isHead ? 'start' : 'end'}
        collisionPadding={8}
        className="w-72 p-0 text-xs"
        onCloseAutoFocus={event => {
          if (!isDone.current) return
          isDone.current = false
          event.preventDefault()
          comparison.focus('second')
        }}
      >
        {/* Of two times, the one both players are compared in. */}
        {kind === 'periods' && (
          <p className="border-b border-border px-3 py-2">
            {t('analysis.compare.common', {
              conditions: comparison.conditions,
            })}
          </p>
        )}
        <Command label={label} shouldFilter={false} defaultValue={peer}>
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
                      disabled={!!noteOf(p)}
                      className="text-xs"
                      onSelect={() => {
                        isDone.current = true
                        comparison.comparePlayer(p.key)
                        handleOpenChange(false)
                      }}
                    >
                      <span className="w-5 shrink-0 text-end tabular-nums text-muted-foreground">
                        {p.jersey}
                      </span>{' '}
                      <span className="min-w-0 truncate" title={p.name}>
                        {p.name}
                      </span>{' '}
                      {noteOf(p) && (
                        <span className="ms-auto shrink-0 text-muted-foreground">
                          {noteOf(p)}
                        </span>
                      )}
                      {p.key === peer && (
                        <Check className="ms-auto size-3" aria-hidden="true" />
                      )}
                    </CommandItem>
                  ))}
                </CommandGroup>
              )
            })}
            {found.length === 0 ? (
              <p className="px-3 py-4 text-center text-muted-foreground">
                {t('timeline.filter.noResults')}
              </p>
            ) : (
              !listed.some(p => !noteOf(p)) && (
                <p className="px-3 py-3 text-muted-foreground">
                  {t('analysis.compare.nobody')}
                </p>
              )
            )}
            {listed.length < players.length && (
              // In reach of the arrows, and in sight below a long list.
              <CommandItem
                value="both teams"
                className="sticky bottom-0 justify-between rounded-none border-t border-border bg-popover px-3 text-xs"
                onSelect={() => change({ ...filter, team: undefined })}
              >
                {t('analysis.compare.bothTeams')}{' '}
                <span className="text-muted-foreground">
                  {t('analysis.compare.timeline')}
                </span>
              </CommandItem>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/** Begins either comparison, or ends the one shown. */
export function CompareActions({
  comparison,
  hasFrames,
}: {
  comparison: PlayerComparison
  /** The view can be limited to video frames. */
  hasFrames?: boolean
}) {
  const { t } = useTranslation()
  const { kind } = comparison
  return (
    <>
      {kind !== 'periods' && (
        <PeriodMenu comparison={comparison} hasFrames={hasFrames}>
          {t('analysis.compare.periods')}
        </PeriodMenu>
      )}
      {kind !== 'players' && (
        <PlayerPicker comparison={comparison}>
          {t('analysis.compare.players')}
        </PlayerPicker>
      )}
      {kind && (
        <Button
          variant="outline"
          size="sm"
          className="h-8 px-2.5 text-xs font-normal"
          onClick={comparison.end}
        >
          {t('analysis.compare.end')}
        </Button>
      )}
    </>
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

/** The heads of a table with a row for each measure: both sides, of which the
 *  second can be changed here, and their difference. */
export function ComparisonHead({
  comparison,
  sides,
  title,
  notes,
  hasFrames,
}: {
  comparison: PlayerComparison
  sides: [ComparedSide, ComparedSide]
  /** What the rows are of. */
  title?: string
  /** Why a side holds nothing, or less. */
  notes: (string | undefined)[]
  hasFrames?: boolean
}) {
  const Head = comparison.kind === 'players' ? PlayerPicker : PeriodMenu
  return (
    <thead>
      <tr className="align-bottom">
        <th scope="col" className="font-normal text-muted-foreground">
          {title}
        </th>
        {sides.map((side, i) => (
          <th key={i} scope="col" title={side.title}>
            {side.team && (
              <span className="block font-normal text-muted-foreground">
                {side.team}
              </span>
            )}{' '}
            {i ? (
              <Head comparison={comparison} isHead hasFrames={hasFrames}>
                {side.label}
              </Head>
            ) : (
              <span className="inline-flex min-h-8 items-center font-semibold">
                {side.label}
              </span>
            )}
          </th>
        ))}
        <th scope="col">
          <span className="inline-flex min-h-8 items-center font-semibold">
            <DifferenceName sides={sides} />
          </span>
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
