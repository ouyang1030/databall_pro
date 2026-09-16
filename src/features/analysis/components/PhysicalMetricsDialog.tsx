import { Fragment, useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AdaptiveDialogContent } from '@/shared/components/AdaptiveDialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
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
import { commands } from '@/lib/bindings'
import type {
  PlayerPhysicalMetrics,
  TeamDistanceTimeSeries,
} from '@/lib/bindings'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import {
  Activity,
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Loader2,
} from 'lucide-react'
import { useAnnotationTimeFilter } from '../hooks/useAnnotationTimeFilter'
import { AnnotationFilterSelects } from './AnnotationFilterSelects'
import { providerPlayerLabel, providerTeamLabel } from '../utils/providerLabels'

interface PhysicalMetricsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

type TeamFilter = 'all' | 'home' | 'away'
type SortDirection = 'ascending' | 'descending'
type SortKey =
  | 'player'
  | 'team'
  | 'totalDistanceKm'
  | 'walkDistanceKm'
  | 'jogDistanceKm'
  | 'runDistanceKm'
  | 'hsrDistanceKm'
  | 'sprintDistanceKm'
  | 'maxSpeed'
  | 'avgSpeed'

interface SortState {
  key: SortKey
  direction: SortDirection
}

const TEAM_COLORS = {
  home: '#3B82F6',
  away: '#EF4444',
  unknown: '#71717A',
} as const

// Speed zone colors (bottom to top: walk → sprint)
const ZONE_COLORS = {
  walk: '#71717A', // zinc — Standing/Walking 0-7 km/h
  jog: '#22C55E', // green — Jogging 7-14 km/h
  run: '#EAB308', // yellow — Running 14-20 km/h
  hsr: '#F97316', // orange — HSR 20-25 km/h
  sprint: '#EF4444', // red — Sprint >25 km/h
} as const

// Single source of truth for the 5 speed zones — drives stacked bars,
// the table column headers, and per-row distance cells. Adding a zone
// here propagates to all three render paths automatically.
type ZoneKey = 'walk' | 'jog' | 'run' | 'hsr' | 'sprint'
const ZONES: readonly {
  key: ZoneKey
  color: string
  /** i18n key for the column header */
  i18nKey: string
  /** i18n key for the speed-range explanation below the table */
  rangeI18nKey: string
  /** Property name on the metrics object (XxxDistanceKm) */
  field:
    | 'walkDistanceKm'
    | 'jogDistanceKm'
    | 'runDistanceKm'
    | 'hsrDistanceKm'
    | 'sprintDistanceKm'
}[] = [
  {
    key: 'walk',
    color: ZONE_COLORS.walk,
    i18nKey: 'analysis.metrics.table.walk',
    rangeI18nKey: 'analysis.metrics.zones.walk',
    field: 'walkDistanceKm',
  },
  {
    key: 'jog',
    color: ZONE_COLORS.jog,
    i18nKey: 'analysis.metrics.table.jog',
    rangeI18nKey: 'analysis.metrics.zones.jog',
    field: 'jogDistanceKm',
  },
  {
    key: 'run',
    color: ZONE_COLORS.run,
    i18nKey: 'analysis.metrics.table.run',
    rangeI18nKey: 'analysis.metrics.zones.run',
    field: 'runDistanceKm',
  },
  {
    key: 'hsr',
    color: ZONE_COLORS.hsr,
    i18nKey: 'analysis.metrics.table.hsr',
    rangeI18nKey: 'analysis.metrics.zones.hsr',
    field: 'hsrDistanceKm',
  },
  {
    key: 'sprint',
    color: ZONE_COLORS.sprint,
    i18nKey: 'analysis.metrics.table.sprint',
    rangeI18nKey: 'analysis.metrics.zones.sprint',
    field: 'sprintDistanceKm',
  },
]

export function PhysicalMetricsDialog({
  open,
  onOpenChange,
}: PhysicalMetricsDialogProps) {
  const { t, i18n } = useTranslation()
  const currentProject = useProjectStore(state => state.currentProject)
  const hasData = useTrackingStore(state => state.hasData)
  const providerAnalysis = useTrackingStore(state => state.providerAnalysis)

  const [metrics, setMetrics] = useState<PlayerPhysicalMetrics[]>([])
  const [timeline, setTimeline] = useState<TeamDistanceTimeSeries[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sortState, setSortState] = useState<SortState | null>(null)

  // Filters
  const [teamFilter, setTeamFilter] = useState<TeamFilter>('all')
  const annotationFilter = useAnnotationTimeFilter()
  const { computeTimeRanges, resetFilters } = annotationFilter

  // Derive unique team IDs from metrics. The side is resolved from the
  // provider roster before the rows leave Rust, so the id itself is only a
  // label here — the ordering fallback covers a dataset that never attributed
  // sides, where either assignment is equally arbitrary.
  const teamIds = [...new Set(metrics.map(m => m.teamId))].sort()
  const homeTeam =
    metrics.find(m => m.side === 'home')?.teamId ?? teamIds[0] ?? 'Home'
  const awayTeam =
    metrics.find(m => m.side === 'away')?.teamId ??
    teamIds.find(id => id !== homeTeam) ??
    'Away'
  const homeTeamName = providerTeamLabel(providerAnalysis, homeTeam)
  const awayTeamName = providerTeamLabel(providerAnalysis, awayTeam)

  // Fetch metrics + timeline when dialog opens or annotation filter changes
  useEffect(() => {
    if (!open || !currentProject || !hasData) return

    const fetchData = async () => {
      setIsLoading(true)
      setError(null)
      try {
        // Hook returns seconds; Rust command expects milliseconds
        const rangesSec = computeTimeRanges()
        const timeRanges =
          rangesSec?.map(
            ([s, e]) => [s * 1000, e * 1000] as [number, number]
          ) ?? null
        const [metricsResult, timelineResult] = await Promise.all([
          commands.computePhysicalMetrics(currentProject.id, timeRanges),
          commands.computeTeamDistanceTimeline(currentProject.id),
        ])
        if (metricsResult.status === 'ok') {
          setMetrics(metricsResult.data)
        } else {
          setError(metricsResult.error.message)
        }
        if (timelineResult.status === 'ok') {
          setTimeline(timelineResult.data)
        }
      } catch (e) {
        setError(String(e))
      } finally {
        setIsLoading(false)
      }
    }

    fetchData()
  }, [open, currentProject, hasData, computeTimeRanges])

  // Reset filters when dialog closes
  useEffect(() => {
    if (!open) {
      setTeamFilter('all')
      setSortState(null)
      resetFilters()
    }
  }, [open, resetFilters])

  // Filter by team (client-side)
  const filteredMetrics = metrics.filter(m => {
    if (teamFilter === 'all') return true
    if (teamFilter === 'home') return m.teamId === homeTeam
    if (teamFilter === 'away') return m.teamId === awayTeam
    return true
  })

  const getSortValue = (
    metric: PlayerPhysicalMetrics,
    key: SortKey
  ): string | number => {
    if (key === 'player') {
      return providerPlayerLabel(providerAnalysis, metric.playerId)
    }
    if (key === 'team') {
      return providerTeamLabel(providerAnalysis, metric.teamId)
    }
    return metric[key]
  }

  const sortedMetrics = filteredMetrics
    .map((metric, index) => ({ metric, index }))
    .sort((a, b) => {
      if (!sortState) return a.index - b.index

      const aValue = getSortValue(a.metric, sortState.key)
      const bValue = getSortValue(b.metric, sortState.key)
      const comparison =
        typeof aValue === 'string' && typeof bValue === 'string'
          ? aValue.localeCompare(bValue, i18n.resolvedLanguage, {
              numeric: true,
              sensitivity: 'base',
            })
          : Number(aValue) - Number(bValue)
      const directedComparison =
        sortState.direction === 'ascending' ? comparison : -comparison

      return directedComparison || a.index - b.index
    })

  const handleSort = (key: SortKey) => {
    setSortState(current =>
      current?.key === key
        ? {
            key,
            direction:
              current.direction === 'ascending' ? 'descending' : 'ascending',
          }
        : { key, direction: 'ascending' }
    )
  }

  const renderSortableHeader = (
    key: SortKey,
    label: string,
    options?: { align?: 'left' | 'center'; color?: string }
  ) => {
    const direction = sortState?.key === key ? sortState.direction : undefined
    const SortIcon =
      direction === 'ascending'
        ? ArrowUp
        : direction === 'descending'
          ? ArrowDown
          : ArrowUpDown

    return (
      <th
        aria-sort={direction ?? 'none'}
        className="border border-divider-strong bg-panel-raised"
        style={{ color: options?.color }}
      >
        <button
          type="button"
          className={`flex w-full items-center gap-1 p-1.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${
            options?.align === 'left' ? 'justify-start' : 'justify-center'
          }`}
          style={{ color: options?.color }}
          aria-label={t('analysis.metrics.sortBy', { column: label })}
          onClick={() => handleSort(key)}
        >
          <span>{label}</span>
          <SortIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
        </button>
      </th>
    )
  }

  // Get team color for a player
  const getTeamColor = (teamId: string) => {
    if (teamId === homeTeam) return TEAM_COLORS.home
    if (teamId === awayTeam) return TEAM_COLORS.away
    return TEAM_COLORS.unknown
  }

  // --- Line chart data: cumulative team distance over time ---
  const getTimelineChartData = () => {
    // Group by minute, build cumulative sums per team
    const minuteMap = new Map<number, { home: number; away: number }>()
    for (const point of timeline) {
      const existing = minuteMap.get(point.minute) ?? { home: 0, away: 0 }
      if (point.teamId === homeTeam) {
        existing.home = point.distanceKm
      } else if (point.teamId === awayTeam) {
        existing.away = point.distanceKm
      }
      minuteMap.set(point.minute, existing)
    }

    // Sort by minute and compute cumulative
    const minutes = [...minuteMap.keys()].sort((a, b) => a - b)
    let cumHome = 0
    let cumAway = 0
    return minutes.map(min => {
      const vals = minuteMap.get(min) ?? { home: 0, away: 0 }
      cumHome += vals.home
      cumAway += vals.away
      return {
        minute: min,
        [homeTeam]: Number(cumHome.toFixed(2)),
        [awayTeam]: Number(cumAway.toFixed(2)),
      }
    })
  }

  // --- Stacked bar chart data: per-player distance by speed zone ---
  const getStackedBarData = () => {
    return filteredMetrics.map(m => ({
      playerId: providerPlayerLabel(providerAnalysis, m.playerId),
      teamId: m.teamId,
      'Walk (0-7)': Number(m.walkDistanceKm.toFixed(3)),
      'Jog (7-14)': Number(m.jogDistanceKm.toFixed(3)),
      'Run (14-20)': Number(m.runDistanceKm.toFixed(3)),
      'HSR (20-25)': Number(m.hsrDistanceKm.toFixed(3)),
      'Sprint (>25)': Number(m.sprintDistanceKm.toFixed(3)),
    }))
  }

  const tooltipStyle = {
    backgroundColor: 'var(--popover)',
    color: 'var(--popover-foreground)',
    border: '1px solid var(--border)',
    borderRadius: '6px',
    fontSize: 12,
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={900}
        header={
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Activity className="h-5 w-5" />
              {t('analysis.metrics.title')}
            </DialogTitle>
            <DialogDescription>
              {t('analysis.metrics.description')}
            </DialogDescription>
          </DialogHeader>
        }
      >
        {!hasData ? (
          <div className="flex items-center gap-2 text-muted-foreground py-8 justify-center">
            <AlertCircle className="h-5 w-5" />
            <span>{t('analysis.metrics.noData')}</span>
          </div>
        ) : (
          <div className="grid gap-4 py-2">
            {/* Filters Row */}
            <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3">
              {/* Team Filter */}
              <div className="min-w-0 space-y-1">
                <Label className="text-xs text-foreground-subtle">
                  {t('analysis.metrics.team')}
                </Label>
                <Select
                  value={teamFilter}
                  onValueChange={v => setTeamFilter(v as TeamFilter)}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-panel border-border text-foreground">
                    <SelectItem value="all">
                      {t('analysis.metrics.allPlayers')}
                    </SelectItem>
                    <SelectItem value="home">
                      <span className="flex items-center gap-1.5">
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ background: TEAM_COLORS.home }}
                        />
                        {homeTeamName}
                      </span>
                    </SelectItem>
                    <SelectItem value="away">
                      <span className="flex items-center gap-1.5">
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ background: TEAM_COLORS.away }}
                        />
                        {awayTeamName}
                      </span>
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <AnnotationFilterSelects {...annotationFilter} />
            </div>

            {/* Loading State */}
            {isLoading && (
              <div className="flex items-center justify-center py-8 text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin mr-2" />
                {t('analysis.metrics.loading')}
              </div>
            )}

            {/* Error State */}
            {error && (
              <div className="bg-red-900/20 text-red-400 p-3 rounded-md flex items-center gap-2 text-sm">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {error}
              </div>
            )}

            {/* ===== ALL PLAYERS: Team cumulative distance line chart ===== */}
            {!isLoading &&
              !error &&
              teamFilter === 'all' &&
              timeline.length > 0 && (
                <div className="bg-panel/50 p-3 rounded-lg border border-border">
                  <div className="text-xs text-muted-foreground mb-2 font-medium">
                    {t('analysis.metrics.cumulativeDistance')}
                  </div>
                  <ResponsiveContainer width="100%" height={300}>
                    <LineChart
                      data={getTimelineChartData()}
                      margin={{ top: 5, right: 20, left: 10, bottom: 5 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--divider-strong)"
                      />
                      <XAxis
                        dataKey="minute"
                        tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                        label={{
                          value: t('analysis.metrics.timeMin'),
                          position: 'insideBottomRight',
                          offset: -5,
                          fill: 'var(--foreground-subtle)',
                          fontSize: 11,
                        }}
                      />
                      <YAxis
                        tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                        label={{
                          value: t('analysis.metrics.distanceKm'),
                          angle: -90,
                          position: 'insideLeft',
                          fill: 'var(--foreground-subtle)',
                          fontSize: 11,
                        }}
                      />
                      <Tooltip
                        contentStyle={tooltipStyle}
                        labelStyle={{ color: 'var(--popover-foreground)' }}
                        labelFormatter={v => `${v} min`}
                      />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Line
                        type="monotone"
                        dataKey={homeTeam}
                        name={homeTeamName}
                        stroke={TEAM_COLORS.home}
                        strokeWidth={2}
                        dot={false}
                      />
                      <Line
                        type="monotone"
                        dataKey={awayTeam}
                        name={awayTeamName}
                        stroke={TEAM_COLORS.away}
                        strokeWidth={2}
                        dot={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}

            {/* ===== HOME/AWAY: Stacked bar chart (distance by speed zone) ===== */}
            {!isLoading &&
              !error &&
              teamFilter !== 'all' &&
              filteredMetrics.length > 0 && (
                <div className="bg-panel/50 p-3 rounded-lg border border-border">
                  <div className="text-xs text-muted-foreground mb-2 font-medium">
                    {t('analysis.metrics.distanceByZone')}
                  </div>
                  <ResponsiveContainer width="100%" height={300}>
                    <BarChart
                      data={getStackedBarData()}
                      margin={{ top: 5, right: 10, left: 10, bottom: 20 }}
                    >
                      <CartesianGrid
                        strokeDasharray="3 3"
                        stroke="var(--divider-strong)"
                      />
                      <XAxis
                        dataKey="playerId"
                        tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                        angle={-45}
                        textAnchor="end"
                        height={60}
                      />
                      <YAxis
                        tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }}
                        label={{
                          value: 'km',
                          angle: -90,
                          position: 'insideLeft',
                          fill: 'var(--foreground-subtle)',
                          fontSize: 11,
                        }}
                      />
                      <Tooltip
                        contentStyle={tooltipStyle}
                        labelStyle={{ color: 'var(--popover-foreground)' }}
                      />
                      <Legend
                        wrapperStyle={{ fontSize: 11 }}
                        content={() => (
                          <div className="flex justify-center gap-3 mt-1 text-[11px]">
                            {(
                              [
                                ['Walk (0-7)', ZONE_COLORS.walk],
                                ['Jog (7-14)', ZONE_COLORS.jog],
                                ['Run (14-20)', ZONE_COLORS.run],
                                ['HSR (20-25)', ZONE_COLORS.hsr],
                                ['Sprint (>25)', ZONE_COLORS.sprint],
                              ] as const
                            ).map(([label, color]) => (
                              <span
                                key={label}
                                className="flex items-center gap-1"
                              >
                                <span
                                  className="w-2.5 h-2.5 inline-block"
                                  style={{ background: color }}
                                />
                                {label}
                              </span>
                            ))}
                          </div>
                        )}
                      />
                      {/* Stack order: Walk (bottom) → Sprint (top) */}
                      <Bar
                        dataKey="Walk (0-7)"
                        stackId="dist"
                        fill={ZONE_COLORS.walk}
                      />
                      <Bar
                        dataKey="Jog (7-14)"
                        stackId="dist"
                        fill={ZONE_COLORS.jog}
                      />
                      <Bar
                        dataKey="Run (14-20)"
                        stackId="dist"
                        fill={ZONE_COLORS.run}
                      />
                      <Bar
                        dataKey="HSR (20-25)"
                        stackId="dist"
                        fill={ZONE_COLORS.hsr}
                      />
                      <Bar
                        dataKey="Sprint (>25)"
                        stackId="dist"
                        fill={ZONE_COLORS.sprint}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}

            {/* Summary Table */}
            {!isLoading && !error && filteredMetrics.length > 0 && (
              <div className="max-h-[min(50dvh,32rem)] overflow-auto overscroll-contain">
                <table className="w-full min-w-[760px] text-xs text-center border-collapse">
                  <thead className="sticky top-0">
                    <tr>
                      {renderSortableHeader(
                        'player',
                        t('analysis.metrics.table.player'),
                        { align: 'left' }
                      )}
                      {renderSortableHeader(
                        'team',
                        t('analysis.metrics.table.team')
                      )}
                      {renderSortableHeader(
                        'totalDistanceKm',
                        t('analysis.metrics.table.total')
                      )}
                      {ZONES.map(z => (
                        <Fragment key={z.key}>
                          {renderSortableHeader(z.field, t(z.i18nKey), {
                            color: z.color,
                          })}
                        </Fragment>
                      ))}
                      {renderSortableHeader(
                        'maxSpeed',
                        t('analysis.metrics.table.maxSpd')
                      )}
                      {renderSortableHeader(
                        'avgSpeed',
                        t('analysis.metrics.table.avgSpd')
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {sortedMetrics.map(({ metric: m }) => (
                      <tr key={m.playerId}>
                        <td className="p-1.5 border border-divider-strong text-foreground text-left font-medium">
                          {providerPlayerLabel(providerAnalysis, m.playerId)}
                        </td>
                        <td className="p-1.5 border border-divider-strong">
                          <span
                            className="inline-block w-2.5 h-2.5 rounded-full"
                            style={{ background: getTeamColor(m.teamId) }}
                            title={providerTeamLabel(
                              providerAnalysis,
                              m.teamId
                            )}
                          />
                        </td>
                        <td className="p-1.5 border border-divider-strong text-foreground font-mono">
                          {m.totalDistanceKm.toFixed(2)}
                        </td>
                        {ZONES.map(z => (
                          <td
                            key={z.key}
                            className="p-1.5 border border-divider-strong font-mono"
                            style={{ color: z.color }}
                          >
                            {m[z.field].toFixed(2)}
                          </td>
                        ))}
                        <td className="p-1.5 border border-divider-strong text-foreground font-mono">
                          {m.maxSpeed.toFixed(2)}
                        </td>
                        <td className="p-1.5 border border-divider-strong text-foreground font-mono">
                          {m.avgSpeed.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div
                  className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground"
                  aria-label={t('analysis.metrics.zones.title')}
                >
                  {ZONES.map(zone => (
                    <span
                      key={zone.key}
                      className="inline-flex items-center gap-1.5"
                    >
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-sm"
                        style={{ background: zone.color }}
                        aria-hidden="true"
                      />
                      {t(zone.rangeI18nKey)}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Empty metrics state */}
            {!isLoading &&
              !error &&
              filteredMetrics.length === 0 &&
              metrics.length > 0 && (
                <div className="text-foreground-subtle text-center py-4 text-sm">
                  {t('analysis.metrics.noMatch')}
                </div>
              )}
          </div>
        )}
      </AdaptiveDialogContent>
    </Dialog>
  )
}
