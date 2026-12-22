import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { TEAM_COLORS } from '@/features/annotation/utils/annotationTeam'
import type { TeamDistanceTimeSeries } from '@/lib/bindings'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { providerTeamLabel } from '../utils/providerLabels'
import { leadAxis, teamDistances, type Lead } from '../utils/teamDistances'

const SIDES = ['home', 'away'] as const
const AXIS = { fill: 'var(--muted-foreground)', fontSize: 11 }

/** Minutes left free on each side of a bar. */
const GAP = 0.2

/** Which team has run more, in all and in every five minutes. */
export function TeamDistances({
  points,
}: {
  points: TeamDistanceTimeSeries[]
}) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const { running, spans, ticks, breaks, total } = teamDistances(
    points,
    analysis?.periodStarts ?? []
  )
  const nameOf = (side: 'home' | 'away') => {
    const name = providerTeamLabel(analysis, side)
    return name === side ? t(`annotation.team.${side}`) : name
  }
  const swatch = (side: 'home' | 'away') => (
    <span
      aria-hidden="true"
      className="size-2.5 shrink-0 rounded-sm"
      style={{ background: TEAM_COLORS[side] }}
    />
  )
  const distances = (of: Lead) =>
    SIDES.map(side => (
      <span key={side} className="flex items-center gap-1.5">
        {swatch(side)}
        {nameOf(side)}{' '}
        <bdi className="ms-auto tabular-nums">{of[side].toFixed(2)} km</bdi>
      </span>
    ))
  const lead = (of: Lead) => (
    <span className="font-semibold">
      {of.lead !== 0 && nameOf(of.lead > 0 ? 'home' : 'away')}{' '}
      <bdi className="tabular-nums">+{Math.abs(of.lead).toFixed(2)} km</bdi>
    </span>
  )
  const chart = { ticks, breaks, end: total.x, distances, lead }
  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
        {distances(total)}
        {lead(total)}
      </div>
      <section>
        <h3 className="font-medium">{t('analysis.metrics.running')}</h3>
        <div className="relative">
          <LeadChart {...chart} data={running} height={250} />
          {SIDES.map(side => (
            <span
              key={side}
              dir="ltr"
              className={`pointer-events-none absolute left-16 flex items-center gap-1.5 text-muted-foreground ${side === 'home' ? 'top-2' : 'bottom-8'}`}
            >
              {swatch(side)}
              {t('analysis.metrics.ranMore', { team: nameOf(side) })}
            </span>
          ))}
        </div>
      </section>
      <section>
        <h3 className="font-medium">{t('analysis.metrics.everyFive')}</h3>
        <LeadChart
          {...chart}
          // The outline of a bar over its minutes, back to zero on both sides.
          data={spans.flatMap(({ to, ...span }) => {
            const [from, until] = [span.x + GAP, to - GAP]
            return [
              { ...span, x: from, lead: 0, of: span },
              { ...span, x: from, of: span },
              { ...span, x: until, of: span },
              { ...span, x: until, lead: 0, of: span },
            ]
          })}
          height={150}
          isBars
        />
      </section>
    </div>
  )
}

/** The home team's lead above zero, the away team's below. */
function LeadChart({
  data,
  ticks,
  breaks,
  end,
  height,
  isBars = false,
  distances,
  lead,
}: {
  data: (Lead & { of?: Lead })[]
  ticks: { x: number; label: string }[]
  /** Where a new period begins. */
  breaks: number[]
  end: number
  height: number
  isBars?: boolean
  distances: (of: Lead) => React.ReactNode
  lead: (of: Lead) => React.ReactNode
}) {
  const id = useId()
  const leads = data.map(of => of.lead)
  const [max, min] = [Math.max(0, ...leads), Math.min(0, ...leads)]
  // Where zero lies in the drawn shape, from its top.
  const zero = max === min ? 0 : max / (max - min)
  const axis = leadAxis(leads)
  return (
    <div dir="ltr">
      <ResponsiveContainer width="100%" height={height}>
        <AreaChart
          data={data}
          margin={{ top: 5, right: 20, left: 0, bottom: 0 }}
        >
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset={zero} stopColor={TEAM_COLORS.home} />
              <stop offset={zero} stopColor={TEAM_COLORS.away} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis
            type="number"
            dataKey="x"
            domain={[0, end]}
            ticks={ticks.map(({ x }) => x)}
            tickFormatter={x => ticks.find(of => of.x === x)?.label ?? ''}
            interval={0}
            tick={AXIS}
          />
          <YAxis
            domain={[axis.ticks[0] ?? 0, axis.ticks.at(-1) ?? 0]}
            ticks={axis.ticks}
            interval={0}
            // The side of zero names the team, so there is no minus.
            tickFormatter={(value: number) => String(Math.abs(value))}
            tick={AXIS}
            unit=" km"
            width={60}
          />
          {breaks.map(x => (
            <ReferenceLine key={x} x={x} stroke="var(--divider-strong)" />
          ))}
          <ReferenceLine y={0} stroke="var(--muted-foreground)" />
          <Tooltip
            cursor={isBars ? false : { stroke: 'var(--muted-foreground)' }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const point = payload[0]?.payload as
                | (Lead & { of?: Lead })
                | undefined
              if (!active || !point) return null
              const of = point.of ?? point
              return (
                <div className="space-y-1 rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground">
                  <p className="tabular-nums">{of.label}</p>
                  <div className="grid gap-0.5">{distances(of)}</div>
                  <p>{lead(of)}</p>
                </div>
              )
            }}
          />
          <Area
            type="linear"
            dataKey="lead"
            baseValue={0}
            fill={`url(#${id})`}
            fillOpacity={isBars ? 0.85 : 0.35}
            stroke={isBars ? 'none' : 'var(--foreground)'}
            strokeWidth={2}
            dot={false}
            activeDot={isBars ? false : undefined}
            isAnimationActive={false}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}
