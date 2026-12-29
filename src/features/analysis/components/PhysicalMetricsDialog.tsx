import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Activity, AlertCircle, Loader2 } from 'lucide-react'
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { useTimelineFilter } from '@/features/timeline/hooks/useTimelineFilter'
import type { PlayerPhysicalMetrics } from '@/lib/bindings'
import {
  AdaptiveDialogContent,
  ANALYSIS_WIDTH,
} from '@/shared/components/AdaptiveDialog'
import { Segments } from '@/shared/components/Segments'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useDataClock } from '../hooks/useDataClock'
import {
  usePassages,
  usePhysicalMetrics,
  useTeamDistances,
} from '../hooks/usePhysicalMetrics'
import {
  NOT_COMPARED,
  usePlayerComparison,
  type ComparisonState,
} from '../hooks/usePlayerComparison'
import { usePlayers } from '../hooks/usePlayers'
import { useDatasetVersion, usePlayerScope } from '../hooks/useScope'
import {
  numberedName,
  playerTeam,
  type Player,
} from '../utils/playerComparison'
import { passageOf, type PassageKey } from '../utils/passages'
import { providerPlayerLabel, providerTeamLabel } from '../utils/providerLabels'
import { sortRows, type Sort } from '../utils/sortRows'
import {
  MetricsTable,
  type PlayerKey,
  type PlayerListProps,
} from './MetricsTable'
import { PassageTable } from './PassageTable'
import { PlayerAnalysisPanel } from './PlayerAnalysisPanel'
import { PlayerBar } from './PlayerComparison'
import { TeamDistances } from './TeamDistances'

/** The five speed zones, slowest first: the columns and the stacked bars. */
const ZONES = [
  { key: 'walk', field: 'walkDistanceKm', color: '#71717A' },
  { key: 'jog', field: 'jogDistanceKm', color: '#22C55E' },
  { key: 'run', field: 'runDistanceKm', color: '#EAB308' },
  { key: 'hsr', field: 'hsrDistanceKm', color: '#F97316' },
  { key: 'sprint', field: 'sprintDistanceKm', color: '#EF4444' },
] as const

type MetricKey =
  | 'totalDistanceKm'
  | (typeof ZONES)[number]['field']
  | 'maxSpeed'
  | 'avgSpeed'

const KMH = 3.6

interface PhysicalMetricsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/** The players of the shared filter's team, or of both. */
function PlayerSelect({
  players,
  value,
  onChange,
}: {
  players: Player[]
  value: Player
  onChange: (key: string) => void
}) {
  const { t } = useTranslation()
  const projectId = useProjectStore(state => state.currentProject?.id)
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const { team } = useTimelineFilter(projectId ?? null, true).filter
  const choices = players.filter(p => !team || p.side === team || p === value)
  return (
    <select
      className="h-8 max-w-60 rounded-md border bg-background px-1.5 text-sm font-normal"
      aria-label={t('analysis.metrics.table.player')}
      value={value.key}
      onChange={e => onChange(e.target.value)}
    >
      {[...new Set(choices.map(p => p.teamId))].map(teamId => (
        <optgroup key={teamId} label={providerTeamLabel(analysis, teamId)}>
          {choices
            .filter(p => p.teamId === teamId)
            .map(p => (
              <option key={p.key} value={p.key}>
                {numberedName(p)}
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
  const players = usePlayers()
  const version = useDatasetVersion()
  const [selected, setSelected] = useState<string | null>(null)
  const [comparison, setComparison] = useState(NOT_COMPARED)
  // Another player or dataset is another question: the comparison ends.
  const show = (key: string | null) => {
    setSelected(key)
    setComparison(NOT_COMPARED)
  }
  const [compared, setCompared] = useState(version)
  if (compared !== version) {
    setCompared(version)
    setComparison(NOT_COMPARED)
  }
  // A player the active dataset does not hold falls back to the summary.
  const player = players.find(p => p.key === selected)
  const [heading, setHeading] = useState<HTMLElement | null>(null)
  const change = (next: boolean) => {
    if (!next) show(null)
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
                    onClick={() => show(null)}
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
              <div ref={setHeading} className="contents" />
            </div>
          </DialogHeader>
        }
      >
        {hasData ? (
          <Metrics
            key={version}
            player={player}
            players={players}
            heading={heading}
            comparison={comparison}
            onComparison={(next, key) => {
              setSelected(key)
              setComparison(next)
            }}
            // The list has a team by its side, or by its ID without a roster.
            onPlayer={({ playerId, teamId, side }) =>
              show(
                players.find(
                  p =>
                    p.playerId === playerId &&
                    (p.side === side || p.teamId === teamId)
                )?.key ?? null
              )
            }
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
  players,
  heading,
  comparison,
  onComparison,
  onPlayer,
  onJump,
}: {
  player: Player | undefined
  players: Player[]
  /** Where the dialog's title has room for the player. */
  heading: HTMLElement | null
  comparison: ComparisonState
  onComparison: (next: ComparisonState, player: string) => void
  onPlayer: (player: PlayerKey) => void
  onJump: () => void
}) {
  const { t, i18n } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const isMapped = !!useDataClock().toVideo
  const scope = usePlayerScope()
  const compared = usePlayerComparison(
    scope,
    player,
    players,
    comparison,
    onComparison
  )
  const { filter } = scope.live
  const [view, setView] = useState<
    'players' | 'zones' | 'passages' | 'timeline'
  >('players')
  const [sort, setSort] = useState<Sort<MetricKey | 'player' | 'team'>>({
    key: 'totalDistanceKm',
    isAscending: false,
  })
  const [passageSort, setPassageSort] = useState<
    Sort<PassageKey | 'player' | 'team'>
  >({ key: 'distance 1', isAscending: false })
  const scrollRef = useRef(0)
  const passageScrollRef = useRef(0)

  // One player's analysis would wait behind the query for all, and so would
  // the passages.
  const answer = usePhysicalMetrics(scope, !player && view !== 'passages')
  const passages = usePassages(
    scope,
    !player && view === 'passages' && !scope.live.annotated
  )
  const isWhole =
    !filter.team && !scope.live.annotated && (filter.time ?? 'all') === 'all'
  const distances = useTeamDistances(
    scope.project,
    !player && view === 'timeline' && isWhole
  )

  const labelOf = (m: PlayerKey, key: 'player' | 'team') =>
    key === 'player'
      ? providerPlayerLabel(analysis, m.playerId)
      : providerTeamLabel(analysis, m.teamId)
  const inTeam = <R extends PlayerKey>(all: R[] | undefined) =>
    (all ?? []).filter(m => !filter.team || m.side === filter.team)
  const rows = sortRows(
    inTeam(answer?.players),
    sort,
    (m, key) => (key === 'player' || key === 'team' ? labelOf(m, key) : m[key]),
    i18n.resolvedLanguage
  )
  const passageRows = sortRows(
    inTeam(passages?.players),
    passageSort,
    (m, key) =>
      key === 'player' || key === 'team'
        ? labelOf(m, key)
        : (passageOf(m, key)?.rate ?? null),
    i18n.resolvedLanguage
  )

  const wholeOnly = isWhole ? undefined : t('analysis.metrics.wholeOnly')
  const continuousOnly = scope.live.annotated
    ? t('analysis.metrics.continuousOnly')
    : undefined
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
    if (view === 'passages') {
      if (continuousOnly) return empty(continuousOnly)
      if (!passages) return waiting
      if (passages.error) return failed(passages.error)
      if (passageRows.length === 0) return empty(t('analysis.scope.empty'))
      return (
        <PassageTable
          // Another question ends the review of the last one.
          key={JSON.stringify([filter.team, filter.time])}
          rows={passageRows}
          hasTeam={!filter.team}
          sort={passageSort}
          onSort={setPassageSort}
          scrollRef={passageScrollRef}
          onScroll={top => {
            passageScrollRef.current = top
          }}
          onPlayer={onPlayer}
          onJump={onJump}
        />
      )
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
      {/* A comparison names its players itself. */}
      {heading &&
        player &&
        !compared.kind &&
        createPortal(
          <div className="flex min-w-0 items-center gap-2 text-sm">
            <span className="text-muted-foreground">
              {playerTeam(player, analysis, t)}
            </span>
            <PlayerSelect
              players={players}
              value={player}
              onChange={key => onComparison({ ...comparison, kind: null }, key)}
            />
          </div>,
          heading
        )}
      <PlayerBar comparison={compared} isUnmapped={!isMapped} />
      {player ? (
        <PlayerAnalysisPanel
          player={player}
          comparison={compared}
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
                value: 'passages',
                label: t('analysis.metrics.passages'),
                unavailable: continuousOnly,
              },
              {
                value: 'timeline',
                label: t('analysis.metrics.difference'),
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

function PlayerTable(list: PlayerListProps<PlayerPhysicalMetrics, MetricKey>) {
  const { t } = useTranslation()
  return (
    <MetricsTable
      {...list}
      groups={[
        {
          label: t('analysis.metrics.distanceKm'),
          columns: [
            {
              key: 'totalDistanceKm',
              label: t('analysis.metrics.table.total'),
            },
            ...ZONES.map(({ key, field, color }) => ({
              key: field,
              label: t(`analysis.metrics.table.${key}`),
              zone: { color, range: t(`analysis.metrics.zones.${key}`) },
            })),
          ],
        },
        {
          label: t('analysis.metrics.speedKmh'),
          columns: [
            {
              key: 'maxSpeed',
              label: t('analysis.metrics.table.maxSpd'),
              hint: t('analysis.metrics.maxHint'),
            },
            { key: 'avgSpeed', label: t('analysis.metrics.table.avgSpd') },
          ],
        },
      ]}
      cell={(m, key) =>
        key === 'maxSpeed' || key === 'avgSpeed'
          ? (KMH * m[key]).toFixed(1)
          : m[key].toFixed(2)
      }
    />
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
            wrapperStyle={{ fontSize: 11, paddingBottom: 16 }}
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
