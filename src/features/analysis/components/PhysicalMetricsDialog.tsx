import { useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Loader2,
} from 'lucide-react'
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { TEAM_COLORS } from '@/features/annotation/utils/annotationTeam'
import { useTimelineFilter } from '@/features/timeline/hooks/useTimelineFilter'
import { cn } from '@/lib/utils'
import type {
  PlayerPhysicalMetrics,
  TeamDistanceTimeSeries,
} from '@/lib/bindings'
import {
  AdaptiveDialogContent,
  ANALYSIS_WIDTH,
} from '@/shared/components/AdaptiveDialog'
import { Segments } from '@/shared/components/Segments'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useDataClock } from '../hooks/useDataClock'
import {
  usePhysicalMetrics,
  useTeamDistances,
} from '../hooks/usePhysicalMetrics'
import { useDatasetVersion, usePlayerScope } from '../hooks/useScope'
import { providerPlayerLabel, providerTeamLabel } from '../utils/providerLabels'
import { PlayerAnalysisPanel } from './PlayerAnalysisPanel'
import { ScopeBar } from './ScopeBar'

/** The five speed zones, slowest first: the columns and the stacked bars. */
const ZONES = [
  { key: 'walk', field: 'walkDistanceKm', color: '#71717A' },
  { key: 'jog', field: 'jogDistanceKm', color: '#22C55E' },
  { key: 'run', field: 'runDistanceKm', color: '#EAB308' },
  { key: 'hsr', field: 'hsrDistanceKm', color: '#F97316' },
  { key: 'sprint', field: 'sprintDistanceKm', color: '#EF4444' },
] as const

const DISTANCES = [
  'totalDistanceKm',
  ...ZONES.map(({ field }) => field),
] as const
const SPEEDS = ['maxSpeed', 'avgSpeed'] as const
type SortKey =
  | 'player'
  | 'team'
  | (typeof DISTANCES)[number]
  | (typeof SPEEDS)[number]
interface Sort {
  key: SortKey
  isAscending: boolean
}

const UNKNOWN_COLOR = '#71717A'
const KMH = 3.6

interface PhysicalMetricsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** The players of the shared filter's team, or of both. */
function PlayerSelect({
  value,
  onChange,
}: {
  value: string
  onChange: (playerId: string) => void
}) {
  const { t, i18n } = useTranslation()
  const projectId = useProjectStore(state => state.currentProject?.id)
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const players = useTrackingStore(state => state.trackedPlayers)
  const { team } = useTimelineFilter(projectId ?? null, true).filter
  const choices = players
    .filter(p => !team || p.side === team || p.playerId === value)
    .map(p => ({ ...p, name: providerPlayerLabel(analysis, p.playerId) }))
    .sort((a, b) =>
      a.name.localeCompare(b.name, i18n.resolvedLanguage, { numeric: true })
    )
  return (
    <select
      className="h-8 max-w-60 rounded-md border bg-background px-1.5 text-sm font-normal"
      aria-label={t('analysis.metrics.table.player')}
      value={value}
      onChange={e => onChange(e.target.value)}
    >
      {[...new Set(players.map(p => p.teamId))]
        .map(teamId => ({
          teamId,
          members: choices.filter(p => p.teamId === teamId),
        }))
        .filter(({ members }) => members.length > 0)
        .map(({ teamId, members }) => (
          <optgroup key={teamId} label={providerTeamLabel(analysis, teamId)}>
            {members.map(p => (
              <option key={p.playerId} value={p.playerId}>
                {p.name}
              </option>
            ))}
          </optgroup>
        ))}
    </select>
  )
}

export function PhysicalMetricsDialog({
  open,
  onOpenChange,
}: PhysicalMetricsDialogProps) {
  const { t } = useTranslation()
  const hasData = useTrackingStore(state => state.hasData)
  const trackedPlayers = useTrackingStore(state => state.trackedPlayers)
  const version = useDatasetVersion()
  const [playerId, setPlayerId] = useState<string | null>(null)
  // A player the active dataset does not hold falls back to the summary.
  const player = trackedPlayers.find(p => p.playerId === playerId)
  const change = (next: boolean) => {
    if (!next) setPlayerId(null)
    onOpenChange(next)
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <AdaptiveDialogContent
        preferredWidth={ANALYSIS_WIDTH}
        aria-describedby={undefined}
        header={
          <DialogHeader>
            <div className="flex min-h-8 flex-wrap items-center gap-3">
              <DialogTitle className="flex items-center gap-2">
                {player ? (
                  <button
                    type="button"
                    className="hover:underline"
                    onClick={() => setPlayerId(null)}
                  >
                    <span
                      aria-hidden="true"
                      className="inline-block rtl:-scale-x-100"
                    >
                      ‹
                    </span>{' '}
                    {t('analysis.metrics.title')}
                  </button>
                ) : (
                  <>
                    <Activity className="size-5" />
                    {t('analysis.metrics.title')}
                  </>
                )}
              </DialogTitle>
              {player && (
                <PlayerSelect value={player.playerId} onChange={setPlayerId} />
              )}
            </div>
          </DialogHeader>
        }
      >
        {hasData ? (
          <Metrics
            key={version}
            player={player}
            onPlayer={setPlayerId}
            onJump={() => change(false)}
          />
        ) : (
          <div className="flex items-center gap-2 text-muted-foreground py-8 justify-center">
            <AlertCircle className="h-5 w-5" />
            <span>{t('analysis.metrics.noData')}</span>
          </div>
        )}
      </AdaptiveDialogContent>
    </Dialog>
  )
}

function Metrics({
  player,
  onPlayer,
  onJump,
}: {
  player: { playerId: string; side: PlayerPhysicalMetrics['side'] } | undefined
  onPlayer: (playerId: string) => void
  onJump: () => void
}) {
  const { t, i18n } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const isMapped = !!useDataClock().toVideo
  const scope = usePlayerScope()
  const { filter } = scope.live
  const [view, setView] = useState<'players' | 'zones' | 'timeline'>('players')
  const [sort, setSort] = useState<Sort>({
    key: 'totalDistanceKm',
    isAscending: false,
  })
  const scrollRef = useRef(0)
  // Another player is another question: the comparison ends.
  const [compared, setCompared] = useState(player?.playerId)
  if (compared !== player?.playerId) {
    setCompared(player?.playerId)
    scope.comparison.end()
  }

  const answer = usePhysicalMetrics(scope)
  const isWhole =
    !filter.team && !scope.live.annotated && (filter.time ?? 'all') === 'all'
  const distances = useTeamDistances(
    scope.project,
    !player && view === 'timeline' && isWhole
  )

  const labelOf = (m: PlayerPhysicalMetrics, key: SortKey) =>
    key === 'player'
      ? providerPlayerLabel(analysis, m.playerId)
      : key === 'team'
        ? providerTeamLabel(analysis, m.teamId)
        : m[key]
  const rows = (answer?.players ?? [])
    .filter(m => !filter.team || m.side === filter.team)
    .sort((a, b) => {
      const [x, y] = [labelOf(a, sort.key), labelOf(b, sort.key)]
      const order =
        typeof x === 'string' && typeof y === 'string'
          ? x.localeCompare(y, i18n.resolvedLanguage, {
              numeric: true,
              sensitivity: 'base',
            })
          : Number(x) - Number(y)
      return sort.isAscending ? order : -order
    })

  const wholeOnly = isWhole ? undefined : t('analysis.metrics.wholeOnly')
  const waiting = (
    <div className="flex items-center justify-center py-12 text-sm text-muted-foreground">
      <Loader2 className="h-5 w-5 animate-spin me-2" />
      {t('analysis.metrics.loading')}
    </div>
  )
  const failed = (message: string) => (
    <div
      role="alert"
      className="flex items-center gap-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive"
    >
      <AlertCircle className="h-4 w-4 shrink-0" />
      {message}
    </div>
  )
  const empty = (text: string) => (
    <p className="py-12 text-center text-sm text-muted-foreground">{text}</p>
  )
  const content = () => {
    if (view === 'timeline') {
      if (wholeOnly) return empty(wholeOnly)
      if (!distances) return waiting
      if (distances.error) return failed(distances.error)
      return <TeamDistances points={distances.points} />
    }
    if (!answer) return waiting
    if (answer.error) return failed(answer.error)
    if (rows.length === 0) return empty(t('analysis.scope.empty'))
    return view === 'zones' ? (
      <ZoneDistances rows={rows} />
    ) : (
      <PlayerTable
        rows={rows}
        hasTeam={!filter.team}
        sort={sort}
        onSort={setSort}
        scrollRef={scrollRef}
        onScroll={top => {
          scrollRef.current = top
        }}
        onPlayer={onPlayer}
      />
    )
  }

  return (
    <div className="grid min-w-0 gap-4">
      <ScopeBar
        shared={scope.shared}
        range={scope.range}
        isUnmapped={!isMapped}
        comparison={scope.comparison}
        isPinHidden={!player}
        live={scope.live}
      />
      {player ? (
        <PlayerAnalysisPanel
          key={player.playerId}
          playerId={player.playerId}
          side={player.side}
          scope={scope}
          onJump={onJump}
        />
      ) : (
        <>
          <Segments
            name="metrics-view"
            label={t('analysis.view')}
            value={view}
            onChange={setView}
            options={[
              { value: 'players', label: t('analysis.metrics.players') },
              { value: 'zones', label: t('analysis.metrics.zones') },
              {
                value: 'timeline',
                label: t('analysis.metrics.cumulative'),
                unavailable: wholeOnly,
              },
            ]}
          />
          {content()}
        </>
      )}
    </div>
  )
}

function PlayerTable({
  rows,
  hasTeam,
  sort,
  onSort,
  scrollRef,
  onScroll,
  onPlayer,
}: {
  rows: PlayerPhysicalMetrics[]
  hasTeam: boolean
  sort: Sort
  onSort: (sort: Sort) => void
  /** Where the list stood when it was last left. */
  scrollRef: RefObject<number>
  onScroll: (top: number) => void
  onPlayer: (playerId: string) => void
}) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)

  const header = (
    key: SortKey,
    label: string,
    zone?: (typeof ZONES)[number]
  ) => {
    const isText = key === 'player' || key === 'team'
    const isActive = sort.key === key
    const Icon = !isActive
      ? ArrowUpDown
      : sort.isAscending
        ? ArrowUp
        : ArrowDown
    return (
      <th
        key={key}
        scope="col"
        aria-sort={
          !isActive ? 'none' : sort.isAscending ? 'ascending' : 'descending'
        }
        className="p-0 font-medium"
      >
        <button
          type="button"
          title={t('analysis.metrics.sortBy', { column: label })}
          className={cn(
            'w-full px-2.5 py-1.5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
            isText ? 'text-start' : 'text-end',
            isActive ? 'text-foreground' : 'text-muted-foreground'
          )}
          // Numbers open with the largest on top, names from A.
          onClick={() =>
            onSort({ key, isAscending: isActive ? !sort.isAscending : isText })
          }
        >
          <span className="inline-flex items-center gap-1">
            {zone && (
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-sm"
                style={{ background: zone.color }}
              />
            )}
            {label}
            <Icon
              className={cn('size-3 shrink-0', !isActive && 'opacity-40')}
              aria-hidden="true"
            />
          </span>
          {zone && (
            <span className="block font-normal whitespace-nowrap">
              {' '}
              <bdi>{t(`analysis.metrics.zones.${zone.key}`)}</bdi>
            </span>
          )}
        </button>
      </th>
    )
  }

  return (
    <div
      ref={element => {
        if (element) element.scrollTop = scrollRef.current
      }}
      onScroll={event => onScroll(event.currentTarget.scrollTop)}
      className="max-h-[calc(100dvh-14rem)] overflow-auto overscroll-contain rounded-md border border-border"
    >
      <table className="w-full min-w-[760px] text-end text-xs tabular-nums">
        <thead className="sticky top-0 z-10 bg-panel-raised align-top">
          <tr className="[&_th]:px-2.5 [&_th]:pt-1.5 [&_th]:text-center [&_th]:font-medium">
            <td colSpan={hasTeam ? 2 : 1} />
            <th scope="colgroup" colSpan={DISTANCES.length}>
              {t('analysis.metrics.distanceKm')}
            </th>
            <th scope="colgroup" colSpan={SPEEDS.length}>
              {t('analysis.metrics.speedKmh')}
            </th>
          </tr>
          <tr>
            {header('player', t('analysis.metrics.table.player'))}
            {hasTeam && header('team', t('analysis.metrics.table.team'))}
            {header('totalDistanceKm', t('analysis.metrics.table.total'))}
            {ZONES.map(zone =>
              header(zone.field, t(`analysis.metrics.table.${zone.key}`), zone)
            )}
            {header('maxSpeed', t('analysis.metrics.table.maxSpd'))}
            {header('avgSpeed', t('analysis.metrics.table.avgSpd'))}
          </tr>
        </thead>
        <tbody className="[&_td]:px-2.5 [&_td]:py-1.5">
          {rows.map(m => (
            <tr
              key={`${m.teamId} ${m.playerId}`}
              className="border-t border-border hover:bg-muted/40"
            >
              <th scope="row" className="px-2.5 py-1.5 text-start font-medium">
                <button
                  type="button"
                  className="text-start underline underline-offset-2"
                  onClick={() => onPlayer(m.playerId)}
                >
                  {providerPlayerLabel(analysis, m.playerId)}
                </button>
              </th>
              {hasTeam && (
                <td className="text-start">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full"
                      style={{
                        background: m.side
                          ? TEAM_COLORS[m.side]
                          : UNKNOWN_COLOR,
                      }}
                    />
                    {providerTeamLabel(analysis, m.teamId)}
                  </span>
                </td>
              )}
              {DISTANCES.map(field => (
                <td key={field}>{m[field].toFixed(2)}</td>
              ))}
              {SPEEDS.map(field => (
                <td key={field}>{(KMH * m[field]).toFixed(1)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const AXIS = { fill: 'var(--muted-foreground)', fontSize: 11 }
const TOOLTIP = {
  contentStyle: {
    backgroundColor: 'var(--popover)',
    color: 'var(--popover-foreground)',
    border: '1px solid var(--border)',
    borderRadius: '6px',
    fontSize: 12,
  },
  labelStyle: { color: 'var(--popover-foreground)' },
}

/** Each player's distance by zone, in the order of the table. */
function ZoneDistances({ rows }: { rows: PlayerPhysicalMetrics[] }) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  return (
    <div dir="ltr">
      <ResponsiveContainer width="100%" height={400}>
        <BarChart
          data={rows.map(m => ({
            name: providerPlayerLabel(analysis, m.playerId),
            ...Object.fromEntries(
              ZONES.map(({ key, field }) => [key, Number(m[field].toFixed(3))])
            ),
          }))}
          margin={{ top: 5, right: 10, left: 10, bottom: 5 }}
        >
          <CartesianGrid
            vertical={false}
            strokeDasharray="3 3"
            stroke="var(--divider-strong)"
          />
          <XAxis
            dataKey="name"
            tick={{ ...AXIS, textAnchor: 'end' }}
            interval={0}
            angle={-45}
            tickMargin={8}
            height={90}
          />
          <YAxis tick={AXIS} unit=" km" width={56} />
          <Tooltip {...TOOLTIP} />
          <Legend
            verticalAlign="top"
            wrapperStyle={{ fontSize: 11 }}
            // From slow to fast, not by name.
            itemSorter={null}
          />
          {ZONES.map(({ key, color }) => (
            <Bar
              key={key}
              dataKey={key}
              name={`${t(`analysis.metrics.table.${key}`)} ${t(`analysis.metrics.zones.${key}`)}`}
              stackId="distance"
              fill={color}
              unit=" km"
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

/** What each team has run up to every minute. */
function TeamDistances({ points }: { points: TeamDistanceTimeSeries[] }) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const minutes = new Map<number, { home: number; away: number }>()
  for (const { side, minute, distanceKm } of points) {
    if (side === null) continue
    const sum = minutes.get(minute) ?? { home: 0, away: 0 }
    sum[side] += distanceKm
    minutes.set(minute, sum)
  }
  const total = { home: 0, away: 0 }
  const data = [...minutes]
    .sort(([a], [b]) => a - b)
    .map(([minute, { home, away }]) => {
      total.home += home
      total.away += away
      return {
        minute,
        home: Number(total.home.toFixed(2)),
        away: Number(total.away.toFixed(2)),
      }
    })
  const nameOf = (side: 'home' | 'away') => {
    const name = providerTeamLabel(analysis, side)
    return name === side ? t(`annotation.team.${side}`) : name
  }
  return (
    <div dir="ltr">
      <ResponsiveContainer width="100%" height={400}>
        <LineChart
          data={data}
          margin={{ top: 5, right: 20, left: 10, bottom: 5 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="var(--divider-strong)" />
          <XAxis dataKey="minute" tick={AXIS} unit="′" />
          <YAxis tick={AXIS} unit=" km" width={60} />
          <Tooltip
            {...TOOLTIP}
            labelFormatter={value =>
              t('analysis.metrics.minuteValue', { value })
            }
          />
          <Legend verticalAlign="top" wrapperStyle={{ fontSize: 11 }} />
          {(['home', 'away'] as const).map(side => (
            <Line
              key={side}
              type="monotone"
              dataKey={side}
              name={nameOf(side)}
              stroke={TEAM_COLORS[side]}
              strokeWidth={2}
              dot={false}
              unit=" km"
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}
