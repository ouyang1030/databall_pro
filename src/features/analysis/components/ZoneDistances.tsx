import { useTranslation } from 'react-i18next'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { PlayerPhysicalMetrics } from '@/lib/bindings'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { providerPlayerLabel } from '../utils/providerLabels'
import { ZONES } from '../utils/speedZones'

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

const keyOf = (m: PlayerPhysicalMetrics) => `${m.teamId} ${m.playerId}`

/** Each player's distance by zone, in the order of the table. Choosing a
 *  player marks the bar. */
export function ZoneDistances({
  rows,
  chosen,
  onChoose,
}: {
  rows: PlayerPhysicalMetrics[]
  chosen: PlayerPhysicalMetrics | undefined
  onChoose: (player: PlayerPhysicalMetrics) => void
}) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  // Two players may share a name.
  const names = new Map(
    rows.map(m => [keyOf(m), providerPlayerLabel(analysis, m.playerId)])
  )
  const choose = (key: unknown) => {
    const player = rows.find(m => keyOf(m) === key)
    if (player) onChoose(player)
  }
  return (
    <div dir="ltr">
      {/* Leaves room for the player's areas. */}
      <ResponsiveContainer width="100%" height={chosen ? 300 : 400}>
        <BarChart
          data={rows.map(m => ({
            key: keyOf(m),
            ...Object.fromEntries(
              ZONES.map(({ key, field }) => [key, Number(m[field].toFixed(3))])
            ),
          }))}
          margin={{ top: 5, right: 10, left: 10, bottom: 5 }}
          className="[&_.recharts-surface]:cursor-pointer [&_g]:outline-none"
          // The names are what the keyboard reaches.
          accessibilityLayer={false}
          // Anywhere above the name, since a substitute's bar is low.
          onClick={({ activeLabel }) => choose(activeLabel)}
        >
          <CartesianGrid
            vertical={false}
            strokeDasharray="3 3"
            stroke="var(--divider-strong)"
          />
          <XAxis
            dataKey="key"
            tick={({ x, y, payload }) => {
              const key = String((payload as { value: unknown }).value)
              return (
                <text
                  role="button"
                  tabIndex={0}
                  aria-pressed={!!chosen && keyOf(chosen) === key}
                  transform={`translate(${x},${y}) rotate(-45)`}
                  dy="0.71em"
                  textAnchor="end"
                  fontSize={AXIS.fontSize}
                  className="fill-muted-foreground outline-none hover:fill-foreground focus-visible:fill-foreground focus-visible:underline aria-pressed:fill-foreground aria-pressed:font-semibold"
                  onClick={e => {
                    e.stopPropagation()
                    choose(key)
                  }}
                  onKeyDown={e => {
                    if (e.key !== 'Enter' && e.key !== ' ') return
                    // Neither the page nor the global shortcuts act on it.
                    e.preventDefault()
                    e.stopPropagation()
                    choose(key)
                  }}
                >
                  {names.get(key)}
                </text>
              )
            }}
            interval={0}
            tickMargin={8}
            height={90}
          />
          <YAxis tick={AXIS} unit=" km" width={56} />
          {chosen && (
            <ReferenceArea
              x1={keyOf(chosen)}
              x2={keyOf(chosen)}
              fill="var(--foreground)"
              fillOpacity={0.14}
            />
          )}
          <Tooltip
            {...TOOLTIP}
            cursor={{ fill: 'var(--foreground)', fillOpacity: 0.08 }}
            // From slow to fast, not by name.
            itemSorter={() => 0}
            labelFormatter={key => names.get(String(key))}
          />
          <Legend
            verticalAlign="top"
            wrapperStyle={{ fontSize: 11, paddingBottom: 16 }}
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
