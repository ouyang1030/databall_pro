import { useEffect, useRef, useState, type ReactNode } from 'react'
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
import type { ZoneStretch } from '@/lib/bindings'
import { Segments } from '@/shared/components/Segments'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import {
  WINDOW,
  zoneTimeline,
  ZONES,
  type ZonePoint,
} from '../utils/speedZones'

export type ZoneUnit = 'metres' | 'shares'

const AXIS = { fill: 'var(--muted-foreground)', fontSize: 11 }

/** A player's distance in every five minutes, stacked by speed zone. */
export function ZoneTimeline({
  name,
  unit,
  onUnit,
  stretches,
  children,
}: {
  name: string
  unit: ZoneUnit
  onUnit: (unit: ZoneUnit) => void
  stretches: ZoneStretch[] | undefined
  /** What there is instead of the areas. */
  children?: ReactNode
}) {
  const { t } = useTranslation()
  // The areas move to the other unit, but do not grow when they open.
  const [isMoving, setMoving] = useState(false)
  const view = useRef<HTMLElement>(null)
  useEffect(() => {
    view.current?.scrollIntoView?.({ block: 'nearest' })
  }, [])
  return (
    <section ref={view} aria-label={name} className="grid min-w-0 gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h3 className="text-sm font-medium">
          <bdi>{name}</bdi>
        </h3>
        {!children && (
          <Segments
            name="zone-unit"
            label={t('analysis.player.distance')}
            value={unit}
            onChange={next => {
              setMoving(
                !window.matchMedia('(prefers-reduced-motion: reduce)').matches
              )
              onUnit(next)
            }}
            options={[
              { value: 'metres', label: t('analysis.metrics.unit.metres') },
              { value: 'shares', label: t('analysis.metrics.unit.shares') },
            ]}
          />
        )}
      </div>
      <div className="grid min-h-70 min-w-0 content-center">
        {children || (
          <ZoneAreas
            stretches={stretches ?? []}
            unit={unit}
            isMoving={isMoving}
          />
        )}
      </div>
    </section>
  )
}

function ZoneAreas({
  stretches,
  unit,
  isMoving,
}: {
  stretches: ZoneStretch[]
  unit: ZoneUnit
  isMoving: boolean
}) {
  const { t } = useTranslation()
  const starts = useTrackingStore(state => state.providerAnalysis?.periodStarts)
  const { points, ticks, breaks, end, isEmpty } = zoneTimeline(
    stretches,
    starts ?? []
  )
  if (isEmpty)
    return (
      <p className="text-center text-sm text-muted-foreground">
        {t('analysis.metrics.tooShort', { n: WINDOW })}
      </p>
    )
  const isShare = unit === 'shares'
  return (
    <div dir="ltr" className="min-w-0">
      <ResponsiveContainer width="100%" height={280}>
        <AreaChart
          data={points}
          margin={{ top: 5, right: 20, left: 0, bottom: 0 }}
          // The reading shows the focus, which a click would frame as well.
          className="[&_.recharts-surface]:outline-none [&_g]:outline-none"
        >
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
            // Rounding would make the shares a little more than 100.
            domain={isShare ? [0, 100] : [0, 'auto']}
            ticks={isShare ? [0, 25, 50, 75, 100] : undefined}
            allowDataOverflow={isShare}
            tick={AXIS}
            unit={isShare ? '%' : ' m'}
            width={60}
          />
          {breaks.map(x => (
            <ReferenceLine
              key={x}
              x={x}
              // Grey that shows on the areas too.
              stroke="var(--foreground)"
              strokeOpacity={0.7}
              strokeDasharray="4 4"
            />
          ))}
          <Tooltip
            cursor={{ stroke: 'var(--foreground)' }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const point = payload[0]?.payload as ZonePoint | undefined
              return active && point?.metres ? <Reading point={point} /> : null
            }}
          />
          {ZONES.map(({ key, color }, zone) => (
            <Area
              key={key}
              dataKey={`${unit}[${zone}]`}
              stackId="distance"
              type="linear"
              fill={color}
              fillOpacity={0.85}
              stroke={color}
              dot={false}
              isAnimationActive={isMoving}
              animationDuration={400}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  )
}

/** The five minutes pointed at, in metres and shares whatever is drawn. */
function Reading({ point }: { point: ZonePoint }) {
  const { t } = useTranslation()
  return (
    <div className="rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground">
      <p className="tabular-nums">{point.label}</p>
      <table className="tabular-nums [&_td]:ps-4 [&_td]:text-end [&_th]:text-start [&_th]:font-normal">
        <tbody>
          <tr className="font-semibold">
            <th scope="row" className="!font-semibold">
              {t('analysis.metrics.table.total')}
            </th>
            <td>{point.total.toFixed(0)} m</td>
          </tr>
          {ZONES.map(({ key, color }, zone) => (
            <tr key={key}>
              <th scope="row">
                <span
                  aria-hidden="true"
                  className="me-1.5 inline-block size-2.5 rounded-sm"
                  style={{ background: color }}
                />
                {t(`analysis.metrics.table.${key}`)}
              </th>
              <td>{(point.metres[zone] ?? 0).toFixed(0)} m</td>
              <td>
                {point.shares && `${(point.shares[zone] ?? 0).toFixed(1)}%`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
