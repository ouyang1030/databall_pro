import { useState, type PointerEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import {
  areaBox,
  normalizedBox,
  PITCH_VIEW,
  RESULT_COLORS,
  type Box,
  type Pass,
  type PassResult,
  type PassView,
  type Point,
  type Route,
  type RouteEnd,
} from '../utils/passes'
import { PitchMarkings } from './PitchMarkings'

const DASHES: Record<PassResult, string | undefined> = {
  completed: undefined,
  failed: '1.4 0.9',
  unknown: '0.3 0.8',
}
const END_COLORS: Record<RouteEnd, string> = {
  start: '#FBBF24',
  end: '#38BDF8',
}

const { x, y, width, height } = PITCH_VIEW

function pitchPoint(event: PointerEvent<SVGSVGElement>): Point {
  const rect = event.currentTarget.getBoundingClientRect()
  return [
    x + (width * (event.clientX - rect.left)) / rect.width,
    -(y + (height * (event.clientY - rect.top)) / rect.height),
  ]
}

function Area({
  box: [x1, y1, x2, y2],
  end,
  outside = false,
}: {
  box: Box
  end: RouteEnd
  outside?: boolean
}) {
  // Inside its line, so that it shows where the other end's area is the same.
  const inset = outside ? 0.7 : 0
  return (
    <rect
      x={Math.min(x1, x2) + inset}
      y={-Math.max(y1, y2) + inset}
      width={Math.max(0, Math.abs(x2 - x1) - 2 * inset)}
      height={Math.max(0, Math.abs(y2 - y1) - 2 * inset)}
      fill={outside ? 'none' : END_COLORS[end]}
      fillOpacity="0.12"
      stroke={END_COLORS[end]}
      strokeWidth="0.4"
      strokeDasharray={outside ? '1.5 1' : undefined}
    />
  )
}

/** Told apart by shape as well as colour: a dot, a cross, a ring. */
function Mark({ at: [px, py], result }: { at: Point; result: PassResult }) {
  if (result === 'failed')
    return (
      <path
        d={`M${px - 0.9} ${-py - 0.9}l1.8 1.8m0 -1.8l-1.8 1.8`}
        fill="none"
        strokeWidth="0.5"
      />
    )
  return (
    <circle
      cx={px}
      cy={-py}
      r="0.8"
      fill={result === 'completed' ? RESULT_COLORS.completed : 'none'}
      strokeWidth="0.35"
    />
  )
}

export function PassMap({
  label,
  passes,
  view,
  routes,
  directed,
  selected,
  drawing,
  onSelect,
  onDraw,
}: {
  label: string
  passes: Pass[]
  view: PassView
  routes: Route[]
  /** The teams attack right. */
  directed: boolean
  selected: string | undefined
  /** The end a drag on the pitch chooses an area for. */
  drawing: RouteEnd | null
  onSelect: (id: string) => void
  onDraw: (box: Box) => void
}) {
  const { t } = useTranslation()
  const [drag, setDrag] = useState<Box | null>(null)
  // The chosen pass lies on top of the others.
  const drawn = [
    ...passes.filter(pass => pass.id !== selected),
    ...passes.filter(pass => pass.id === selected),
  ]
  return (
    <div dir="ltr" className="min-w-0 space-y-1">
      <svg
        role="img"
        aria-label={label}
        viewBox={`${x} ${y} ${width} ${height}`}
        className={cn(
          'w-full rounded-lg border border-border bg-workspace select-none',
          drawing && 'cursor-crosshair touch-none'
        )}
        style={{ aspectRatio: width / height }}
        onPointerDown={event => {
          if (!drawing) return
          event.currentTarget.setPointerCapture(event.pointerId)
          const point = pitchPoint(event)
          setDrag([...point, ...point])
        }}
        onPointerMove={event => {
          if (drag) setDrag([drag[0], drag[1], ...pitchPoint(event)])
        }}
        onPointerCancel={() => setDrag(null)}
        onPointerUp={event => {
          const box =
            drag && normalizedBox([drag[0], drag[1], ...pitchPoint(event)])
          setDrag(null)
          if (box) onDraw(box)
        }}
      >
        <PitchMarkings />
        {routes.flatMap((route, i) =>
          (['start', 'end'] as const).map(end => {
            const place = route[end]
            return (
              place && (
                <Area
                  key={`${i}${end}`}
                  box={areaBox(place.area)}
                  end={end}
                  outside={place.outside}
                />
              )
            )
          })
        )}
        <g className={drawing ? 'pointer-events-none' : 'cursor-pointer'}>
          {drawn.map(pass => {
            const { id, start, end, result } = pass
            const chosen = id === selected
            const point = view === 'end' ? end : start
            if (!point) return null
            return (
              <g
                key={id}
                data-pass={id}
                stroke={chosen ? '#FFFFFF' : RESULT_COLORS[result]}
                opacity={chosen || selected === undefined ? 1 : 0.6}
                onClick={() => onSelect(id)}
              >
                {view === 'route' && end ? (
                  <>
                    <line
                      x1={point[0]}
                      y1={-point[1]}
                      x2={end[0]}
                      y2={-end[1]}
                      stroke="transparent"
                      strokeWidth="2"
                    />
                    <line
                      data-route={result}
                      x1={point[0]}
                      y1={-point[1]}
                      x2={end[0]}
                      y2={-end[1]}
                      strokeWidth={chosen ? 0.7 : 0.35}
                      strokeDasharray={DASHES[result]}
                    />
                    <circle
                      cx={point[0]}
                      cy={-point[1]}
                      r="0.5"
                      fill={chosen ? '#FFFFFF' : RESULT_COLORS[result]}
                      stroke="none"
                    />
                    {result === 'failed' ? (
                      <Mark at={end} result={result} />
                    ) : (
                      <path
                        d="M-1.6 -0.8L0 0L-1.6 0.8"
                        fill="none"
                        strokeWidth="0.4"
                        transform={`translate(${end[0]} ${-end[1]}) rotate(${(Math.atan2(point[1] - end[1], end[0] - point[0]) * 180) / Math.PI})`}
                      />
                    )}
                  </>
                ) : (
                  <Mark at={point} result={result} />
                )}
              </g>
            )
          })}
        </g>
        {drag && drawing && <Area box={drag} end={drawing} />}
      </svg>
      {directed && (
        <p className="text-center text-[11px] text-muted-foreground">
          {t('analysis.explorer.attack')} →
        </p>
      )}
    </div>
  )
}
