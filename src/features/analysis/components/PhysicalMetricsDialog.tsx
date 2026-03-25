import { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
import { AlertCircle, Loader2, Activity } from 'lucide-react'
import { useAnnotationTimeFilter } from '../hooks/useAnnotationTimeFilter'
import { AnnotationFilterSelects } from './AnnotationFilterSelects'

interface PhysicalMetricsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

type TeamFilter = 'all' | 'home' | 'away'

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

export function PhysicalMetricsDialog({
  open,
  onOpenChange,
}: PhysicalMetricsDialogProps) {
  const { t } = useTranslation()
  const currentProject = useProjectStore(state => state.currentProject)
  const hasData = useTrackingStore(state => state.hasData)

  const [metrics, setMetrics] = useState<PlayerPhysicalMetrics[]>([])
  const [timeline, setTimeline] = useState<TeamDistanceTimeSeries[]>([])
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Filters
  const [teamFilter, setTeamFilter] = useState<TeamFilter>('all')
  const annotationFilter = useAnnotationTimeFilter()
  const { computeTimeRanges, resetFilters } = annotationFilter

  // Derive unique team IDs from metrics
  const teamIds = [...new Set(metrics.map(m => m.teamId))].sort()
  const homeTeam = teamIds[0] ?? 'Home'
  const awayTeam = teamIds[1] ?? 'Away'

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
      playerId: m.playerId,
      teamId: m.teamId,
      'Walk (0-7)': Number(m.walkDistanceKm.toFixed(3)),
      'Jog (7-14)': Number(m.jogDistanceKm.toFixed(3)),
      'Run (14-20)': Number(m.runDistanceKm.toFixed(3)),
      'HSR (20-25)': Number(m.hsrDistanceKm.toFixed(3)),
      'Sprint (>25)': Number(m.sprintDistanceKm.toFixed(3)),
    }))
  }

  const tooltipStyle = {
    backgroundColor: '#18181b',
    border: '1px solid #3f3f46',
    borderRadius: '6px',
    fontSize: 12,
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[900px] max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Activity className="h-5 w-5" />
            {t('analysis.metrics.title')}
          </DialogTitle>
          <DialogDescription>
            {t('analysis.metrics.description')}
          </DialogDescription>
        </DialogHeader>

        {!hasData ? (
          <div className="flex items-center gap-2 text-zinc-400 py-8 justify-center">
            <AlertCircle className="h-5 w-5" />
            <span>{t('analysis.metrics.noData')}</span>
          </div>
        ) : (
          <div className="grid gap-4 py-2">
            {/* Filters Row */}
            <div className="grid grid-cols-4 gap-3">
              {/* Team Filter */}
              <div className="space-y-1">
                <Label className="text-xs text-zinc-500">
                  {t('analysis.metrics.team')}
                </Label>
                <Select
                  value={teamFilter}
                  onValueChange={v => setTeamFilter(v as TeamFilter)}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-zinc-900 border-zinc-800 text-zinc-200">
                    <SelectItem value="all">
                      {t('analysis.metrics.allPlayers')}
                    </SelectItem>
                    <SelectItem value="home">
                      <span className="flex items-center gap-1.5">
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ background: TEAM_COLORS.home }}
                        />
                        {homeTeam}
                      </span>
                    </SelectItem>
                    <SelectItem value="away">
                      <span className="flex items-center gap-1.5">
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ background: TEAM_COLORS.away }}
                        />
                        {awayTeam}
                      </span>
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <AnnotationFilterSelects {...annotationFilter} />
            </div>

            {/* Loading State */}
            {isLoading && (
              <div className="flex items-center justify-center py-8 text-zinc-400">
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
                <div className="bg-zinc-900/50 p-3 rounded-lg border border-zinc-800">
                  <div className="text-xs text-zinc-400 mb-2 font-medium">
                    {t('analysis.metrics.cumulativeDistance')}
                  </div>
                  <ResponsiveContainer width="100%" height={300}>
                    <LineChart
                      data={getTimelineChartData()}
                      margin={{ top: 5, right: 20, left: 10, bottom: 5 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#3f3f46" />
                      <XAxis
                        dataKey="minute"
                        tick={{ fill: '#a1a1aa', fontSize: 11 }}
                        label={{
                          value: t('analysis.metrics.timeMin'),
                          position: 'insideBottomRight',
                          offset: -5,
                          fill: '#71717a',
                          fontSize: 11,
                        }}
                      />
                      <YAxis
                        tick={{ fill: '#a1a1aa', fontSize: 11 }}
                        label={{
                          value: t('analysis.metrics.distanceKm'),
                          angle: -90,
                          position: 'insideLeft',
                          fill: '#71717a',
                          fontSize: 11,
                        }}
                      />
                      <Tooltip
                        contentStyle={tooltipStyle}
                        labelStyle={{ color: '#e4e4e7' }}
                        labelFormatter={v => `${v} min`}
                      />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Line
                        type="monotone"
                        dataKey={homeTeam}
                        stroke={TEAM_COLORS.home}
                        strokeWidth={2}
                        dot={false}
                      />
                      <Line
                        type="monotone"
                        dataKey={awayTeam}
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
                <div className="bg-zinc-900/50 p-3 rounded-lg border border-zinc-800">
                  <div className="text-xs text-zinc-400 mb-2 font-medium">
                    {t('analysis.metrics.distanceByZone')}
                  </div>
                  <ResponsiveContainer width="100%" height={300}>
                    <BarChart
                      data={getStackedBarData()}
                      margin={{ top: 5, right: 10, left: 10, bottom: 20 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#3f3f46" />
                      <XAxis
                        dataKey="playerId"
                        tick={{ fill: '#a1a1aa', fontSize: 11 }}
                        angle={-45}
                        textAnchor="end"
                        height={60}
                      />
                      <YAxis
                        tick={{ fill: '#a1a1aa', fontSize: 11 }}
                        label={{
                          value: 'km',
                          angle: -90,
                          position: 'insideLeft',
                          fill: '#71717a',
                          fontSize: 11,
                        }}
                      />
                      <Tooltip
                        contentStyle={tooltipStyle}
                        labelStyle={{ color: '#e4e4e7' }}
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
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-center border-collapse">
                  <thead>
                    <tr>
                      <th className="p-1.5 border border-zinc-700 bg-zinc-800 text-zinc-400 text-left">
                        {t('analysis.metrics.table.player')}
                      </th>
                      <th className="p-1.5 border border-zinc-700 bg-zinc-800 text-zinc-400">
                        {t('analysis.metrics.table.team')}
                      </th>
                      <th className="p-1.5 border border-zinc-700 bg-zinc-800 text-zinc-400">
                        {t('analysis.metrics.table.total')}
                      </th>
                      <th
                        className="p-1.5 border border-zinc-700 bg-zinc-800 text-zinc-400"
                        style={{ color: ZONE_COLORS.walk }}
                      >
                        {t('analysis.metrics.table.walk')}
                      </th>
                      <th
                        className="p-1.5 border border-zinc-700 bg-zinc-800 text-zinc-400"
                        style={{ color: ZONE_COLORS.jog }}
                      >
                        {t('analysis.metrics.table.jog')}
                      </th>
                      <th
                        className="p-1.5 border border-zinc-700 bg-zinc-800 text-zinc-400"
                        style={{ color: ZONE_COLORS.run }}
                      >
                        {t('analysis.metrics.table.run')}
                      </th>
                      <th
                        className="p-1.5 border border-zinc-700 bg-zinc-800 text-zinc-400"
                        style={{ color: ZONE_COLORS.hsr }}
                      >
                        {t('analysis.metrics.table.hsr')}
                      </th>
                      <th
                        className="p-1.5 border border-zinc-700 bg-zinc-800 text-zinc-400"
                        style={{ color: ZONE_COLORS.sprint }}
                      >
                        {t('analysis.metrics.table.sprint')}
                      </th>
                      <th className="p-1.5 border border-zinc-700 bg-zinc-800 text-zinc-400">
                        {t('analysis.metrics.table.maxSpd')}
                      </th>
                      <th className="p-1.5 border border-zinc-700 bg-zinc-800 text-zinc-400">
                        {t('analysis.metrics.table.avgSpd')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredMetrics.map(m => (
                      <tr key={m.playerId}>
                        <td className="p-1.5 border border-zinc-700 text-zinc-200 text-left font-medium">
                          {m.playerId}
                        </td>
                        <td className="p-1.5 border border-zinc-700">
                          <span
                            className="inline-block w-2.5 h-2.5 rounded-full"
                            style={{ background: getTeamColor(m.teamId) }}
                            title={m.teamId}
                          />
                        </td>
                        <td className="p-1.5 border border-zinc-700 text-zinc-300 font-mono">
                          {m.totalDistanceKm.toFixed(2)}
                        </td>
                        <td
                          className="p-1.5 border border-zinc-700 font-mono"
                          style={{ color: ZONE_COLORS.walk }}
                        >
                          {m.walkDistanceKm.toFixed(2)}
                        </td>
                        <td
                          className="p-1.5 border border-zinc-700 font-mono"
                          style={{ color: ZONE_COLORS.jog }}
                        >
                          {m.jogDistanceKm.toFixed(2)}
                        </td>
                        <td
                          className="p-1.5 border border-zinc-700 font-mono"
                          style={{ color: ZONE_COLORS.run }}
                        >
                          {m.runDistanceKm.toFixed(2)}
                        </td>
                        <td
                          className="p-1.5 border border-zinc-700 font-mono"
                          style={{ color: ZONE_COLORS.hsr }}
                        >
                          {m.hsrDistanceKm.toFixed(2)}
                        </td>
                        <td
                          className="p-1.5 border border-zinc-700 font-mono"
                          style={{ color: ZONE_COLORS.sprint }}
                        >
                          {m.sprintDistanceKm.toFixed(2)}
                        </td>
                        <td className="p-1.5 border border-zinc-700 text-zinc-300 font-mono">
                          {m.maxSpeed.toFixed(2)}
                        </td>
                        <td className="p-1.5 border border-zinc-700 text-zinc-300 font-mono">
                          {m.avgSpeed.toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Empty metrics state */}
            {!isLoading &&
              !error &&
              filteredMetrics.length === 0 &&
              metrics.length > 0 && (
                <div className="text-zinc-500 text-center py-4 text-sm">
                  {t('analysis.metrics.noMatch')}
                </div>
              )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
