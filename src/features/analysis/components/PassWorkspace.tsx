import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { Annotation, ProviderAnalysisData, TeamSide } from '@/lib/bindings'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import {
  teamLabel,
  teamNamesOf,
} from '@/features/annotation/utils/annotationTeam'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import {
  eventScope,
  matchClock,
  type DataClock,
  type EventConditions,
} from '../utils/eventScope'
import {
  ANYWHERE,
  followsRoute,
  LEFT_TO_RIGHT,
  normalizedBox,
  passesOf,
  passStats,
  RESULT_COLORS,
  RESULTS,
  RIGHT_TO_LEFT,
  SHORTCUTS,
  ZONE_GROUPS,
  zoneOf,
  type Box,
  type Pass,
  type PassResult,
  type PassStats,
  type PassView,
  type Place,
  type Route,
  type RouteEnd,
  type Zone,
} from '../utils/passes'
import { providerPlayerLabel } from '../utils/providerLabels'
import { previewRange } from '../utils/stats'
import { PassMap } from './PassMap'
import { StatsReview } from './StatsReview'

const field =
  'h-7 min-w-0 rounded border border-border bg-background px-1.5 text-xs disabled:opacity-40'
const toggle =
  'h-7 rounded border border-border px-2 text-xs hover:bg-muted disabled:opacity-40 aria-pressed:border-primary/40 aria-pressed:bg-primary/15'
const MINUS = '−'
const MIN_KNOWN = 10

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** A signed number, with a real minus. */
function signed(value: number, digits: number) {
  const text = Math.abs(value).toFixed(digits)
  return Number(text) === 0
    ? text
    : (value < 0 ? MINUS : value > 0 ? '+' : '') + text
}

/** The end of a pass, and where it has to be. */
function PlaceField({
  end,
  place,
  directed,
  disabled,
  drawing,
  onChange,
  onDraw,
}: {
  end: RouteEnd
  place: Place | null
  /** Zones need a direction of attack. */
  directed: boolean
  disabled: boolean
  drawing: boolean
  onChange: (place: Place | null) => void
  onDraw: (on: boolean) => void
}) {
  const { t } = useTranslation()
  const name = t(`analysis.explorer.${end}`)
  const box = place && typeof place.area !== 'string' ? place.area : null
  return (
    <div
      role="group"
      aria-label={name}
      className="flex min-w-0 flex-wrap items-center gap-1.5"
    >
      <span className="w-10 shrink-0 text-muted-foreground">{name}</span>
      <select
        className={field}
        aria-label={name}
        disabled={disabled}
        value={!place ? '' : box ? 'box' : (place.area as Zone)}
        onChange={event => {
          const zone = event.target.value
          if (zone === 'box') return
          onChange(
            zone
              ? { area: zone as Zone, outside: place?.outside ?? false }
              : null
          )
        }}
      >
        <option value="">{t('analysis.explorer.anywhere')}</option>
        {box && <option value="box">{t('analysis.explorer.drawn')}</option>}
        {directed &&
          ZONE_GROUPS.map(({ name: group, zones }) => (
            <optgroup key={group} label={t(`analysis.explorer.${group}`)}>
              {zones.map(zone => (
                <option key={zone} value={zone}>
                  {t(`analysis.explorer.zone.${zone}`)}
                </option>
              ))}
            </optgroup>
          ))}
      </select>
      <button
        type="button"
        className={toggle}
        aria-pressed={!!place?.outside}
        disabled={disabled || !place}
        onClick={() => place && onChange({ ...place, outside: !place.outside })}
      >
        {t('analysis.explorer.outside')}
      </button>
      <button
        type="button"
        className={toggle}
        aria-pressed={drawing}
        disabled={disabled}
        onClick={() => onDraw(!drawing)}
      >
        {t('analysis.explorer.draw')}
      </button>
      {drawing && (
        <form
          key={JSON.stringify(box)}
          className="flex flex-wrap items-center gap-1"
          onSubmit={event => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            const next = normalizedBox(
              ['x1', 'y1', 'x2', 'y2'].map(key => Number(data.get(key))) as Box
            )
            if (next) onChange({ area: next, outside: place?.outside ?? false })
          }}
        >
          {['x1', 'y1', 'x2', 'y2'].map((key, i) => (
            <input
              key={key}
              required
              name={key}
              type="number"
              step="any"
              min={i % 2 ? -34 : -52.5}
              max={i % 2 ? 34 : 52.5}
              aria-label={`${name} ${key}`}
              placeholder={key}
              defaultValue={box?.[i]?.toFixed(1)}
              className={cn(field, 'w-14')}
            />
          ))}
          <button className={toggle}>{t('analysis.explorer.apply')}</button>
        </form>
      )}
    </div>
  )
}

interface Side {
  name: 'a' | 'b'
  passes: Pass[]
  stats: PassStats
  seconds: number | null
  clipsAt: ReturnType<typeof eventScope>['clipsAt']
}

export function PassWorkspace({
  data,
  conditions,
  annotations,
  clock,
  toVideo,
  describe,
  onBack,
  onJump,
}: {
  data: ProviderAnalysisData
  /** The filter as it applies now: side B. */
  conditions: EventConditions
  annotations: Annotation[]
  clock: DataClock
  /** Data to video seconds; null without a mapping. */
  toVideo: ((time: number) => number) | null
  describe: (conditions: EventConditions) => string
  onBack: () => void
  onJump: () => void
}) {
  const { t } = useTranslation()
  const duration = usePlaybackStore(s => s.duration)
  const [pin, setPin] = useState<EventConditions | null>(null)
  const [chosenPasser, setPasser] = useState('')
  const [routes, setRoutes] = useState<Route[]>(ANYWHERE)
  const [chosenView, setView] = useState<PassView>('route')
  const [result, setResult] = useState<PassResult | null>(null)
  const [drawing, setDrawing] = useState<RouteEnd | null>(null)
  const [reviewed, setReviewed] = useState<'a' | 'b'>('b')
  const [selected, setSelected] = useState<string>()

  const all = passesOf(data)
  const { homeAttacksRight: directed, passOutcomes: outcomes } = data
  const hasEnds = all.some(pass => pass.end)
  const view = hasEnds ? chosenView : 'start'

  // Both sides share the passer, who must play for the teams of both.
  const allowed = (side: TeamSide | null) =>
    [conditions, ...(pin ? [pin] : [])].every(
      ({ filter }) => !filter.team || filter.team === side
    )
  const players = new Map<string, { side: TeamSide | null; name: string }>()
  for (const { playerId, side } of all)
    if (playerId && allowed(side) && !players.has(playerId))
      players.set(playerId, {
        side,
        name: providerPlayerLabel(data, playerId),
      })
  const passers = [...players].sort(
    ([, a], [, b]) =>
      (b.side ?? '').localeCompare(a.side ?? '') || a.name.localeCompare(b.name)
  )
  const passer = players.has(chosenPasser) ? chosenPasser : ''

  const resolve = (name: 'a' | 'b', of: EventConditions) => {
    const scope = eventScope(of, annotations, clock)
    const before = all.filter(
      pass =>
        scope.includes(pass.side, pass.time) &&
        (!passer || pass.playerId === passer)
    )
    const passes = before.filter(pass => followsRoute(pass, routes))
    return {
      name,
      before,
      passes,
      seconds: scope.seconds,
      clipsAt: scope.clipsAt,
      stats: passStats(passes, outcomes, scope.seconds),
    }
  }
  const live = resolve('b', conditions)
  const pinned = pin && resolve('a', pin)
  const sides = pinned ? [pinned, live] : [live]
  const side = (reviewed === 'a' && pinned) || live
  const pinnedIds = new Set(pinned?.passes.map(({ id }) => id))
  const inBoth = live.passes.filter(({ id }) => pinnedIds.has(id)).length

  const sliced = (passes: Pass[]) =>
    result ? passes.filter(pass => pass.result === result) : passes
  const list = sliced(side.passes)
  const current = Math.max(
    0,
    list.findIndex(pass => pass.id === selected)
  )
  const pass = list[current]

  const change = (end: RouteEnd, place: Place | null) => {
    // Two routes are a shortcut; changing an end keeps its first.
    setRoutes([{ ...(routes[0] ?? { start: null, end: null }), [end]: place }])
  }
  const review = (name: 'a' | 'b', id?: string) => {
    setReviewed(name)
    setSelected(id)
  }
  const slice = (name: 'a' | 'b', next: PassResult | null) => {
    setResult(next === result && name === side.name ? null : next)
    review(name)
  }

  const player = (id: string) => providerPlayerLabel(data, id)
  // Inline CSV events name a team at most.
  const passerOf = ({ playerId, side }: Pass) =>
    playerId
      ? player(playerId)
      : side
        ? teamLabel(t, side, teamNamesOf(data))
        : t('analysis.explorer.unknownPlayer')
  const resultName = (of: PassResult) =>
    t(
      of === 'completed' && outcomes === 'received'
        ? 'analysis.explorer.received'
        : `analysis.explorer.${of}`
    )
  const resultText = (of: Pass) =>
    of.offside ? t('analysis.explorer.offside') : resultName(of.result)
  const clockText = (of: Pass) => matchClock(of.time, of.period, clock.starts)
  const zoneText = (point: Pass['start']) => {
    const zone = point && directed && zoneOf(point)
    return zone ? t(`analysis.explorer.zone.${zone}`) : undefined
  }

  const moments = toVideo
    ? list.map(of => {
        const at = toVideo(of.time)
        const i = clock.starts.findIndex(([id]) => id === of.period)
        const from = clock.starts[i]?.[1]
        const to = clock.ends[i]
        return {
          start: at,
          end: at,
          caption: `${clockText(of)} ${passerOf(of)}`,
          bounds:
            from !== undefined && to !== undefined && from < to
              ? ([toVideo(from), toVideo(to)] as [number, number])
              : undefined,
        }
      })
    : []
  const unplayable = moments.filter(m => !previewRange(m, duration)).length

  const missing = RESULTS.map(
    of => side.before.filter(p => p.result === of && !p.end).length
  )
  const undrawn = list.filter(
    of => !(view === 'end' ? of.end : of.start)
  ).length
  const isSwitch = [
    SHORTCUTS.switchWings,
    [LEFT_TO_RIGHT],
    [RIGHT_TO_LEFT],
  ].find(route => same(route, routes))

  const notes: ReactNode[] = [
    chosenPasser &&
      !passer &&
      t('analysis.explorer.passerLost', { name: player(chosenPasser) }),
    outcomes === 'received' && t('analysis.explorer.receivedOnly'),
    outcomes === 'missing' && t('analysis.explorer.noOutcomes'),
    !directed && t('analysis.explorer.noDirection'),
    hasEnds &&
      missing.some(Boolean) &&
      t('analysis.explorer.missingEnds', {
        completed: missing[0],
        failed: missing[1],
        unknown: missing[2],
        received: resultName('completed'),
        failedName: resultName('failed'),
        unknownName: resultName('unknown'),
      }),
    undrawn > 0 && t('analysis.explorer.unplaced', { n: undrawn }),
    inBoth > 0 && t('analysis.explorer.inBoth', { n: inBoth }),
    sides.some(
      ({ stats }) =>
        stats.rate !== null && stats.completed + stats.failed < MIN_KNOWN
    ) && t('analysis.explorer.fewKnown', { n: MIN_KNOWN }),
  ].filter(Boolean)

  if (all.length === 0)
    return (
      <div className="space-y-3 text-xs">
        <Button variant="outline" size="sm" onClick={onBack}>
          {t('analysis.explorer.back')}
        </Button>
        <p className="py-12 text-center text-muted-foreground">
          {t('analysis.explorer.noPasses')}
        </p>
      </div>
    )

  return (
    <div className="grid min-w-0 gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          className="h-7 text-xs"
          onClick={onBack}
        >
          {t('analysis.explorer.back')}
        </Button>
        <select
          className={cn(field, 'max-w-48')}
          aria-label={t('analysis.explorer.passer')}
          disabled={passers.length === 0}
          value={passer}
          onChange={event => setPasser(event.target.value)}
        >
          <option value="">{t('analysis.explorer.allPlayers')}</option>
          {passers.map(([id, { name }]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        <div
          role="group"
          aria-label={t('analysis.explorer.map')}
          className="flex gap-1"
        >
          {(['start', 'end', 'route'] as const).map(of => (
            <button
              key={of}
              type="button"
              className={toggle}
              aria-pressed={view === of}
              disabled={of !== 'start' && !hasEnds}
              onClick={() => setView(of)}
            >
              {t(`analysis.explorer.view.${of}`)}
            </button>
          ))}
        </div>
        <div className="ms-auto flex gap-1">
          <button
            type="button"
            className={toggle}
            onClick={() => {
              setPin(structuredClone(conditions))
              review('b')
            }}
          >
            {t('analysis.explorer.pin')}
          </button>
          {pin && (
            <button
              type="button"
              className={toggle}
              onClick={() => {
                setPin(null)
                review('b')
              }}
            >
              {t('analysis.explorer.unpin')}
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {(['start', 'end'] as const).map(end => (
          <PlaceField
            key={end}
            end={end}
            place={routes[0]?.[end] ?? null}
            directed={directed}
            disabled={end === 'end' && !hasEnds}
            drawing={drawing === end}
            onChange={place => change(end, place)}
            onDraw={on => setDrawing(on ? end : null)}
          />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {directed &&
          hasEnds &&
          (Object.keys(SHORTCUTS) as (keyof typeof SHORTCUTS)[]).map(name => {
            const on =
              name === 'switchWings'
                ? !!isSwitch
                : same(SHORTCUTS[name], routes)
            return (
              <button
                key={name}
                type="button"
                className={toggle}
                aria-pressed={on}
                onClick={() => setRoutes(on ? ANYWHERE : SHORTCUTS[name])}
              >
                {t(`analysis.explorer.shortcut.${name}`)}
              </button>
            )
          })}
        {isSwitch && (
          <select
            className={field}
            aria-label={t('analysis.explorer.shortcut.switchWings')}
            value={
              isSwitch.length > 1
                ? 'both'
                : same(isSwitch, [LEFT_TO_RIGHT])
                  ? 'right'
                  : 'left'
            }
            onChange={event =>
              setRoutes(
                event.target.value === 'both'
                  ? SHORTCUTS.switchWings
                  : [
                      event.target.value === 'right'
                        ? LEFT_TO_RIGHT
                        : RIGHT_TO_LEFT,
                    ]
              )
            }
          >
            <option value="both">{t('analysis.explorer.bothWays')}</option>
            <option value="right">{t('analysis.explorer.toRight')}</option>
            <option value="left">{t('analysis.explorer.toLeft')}</option>
          </select>
        )}
        {!same(routes, ANYWHERE) && (
          <button
            type="button"
            className="px-1 text-muted-foreground hover:text-foreground hover:underline"
            onClick={() => setRoutes(ANYWHERE)}
          >
            {t('analysis.explorer.clearAreas')}
          </button>
        )}
      </div>

      <div
        className={cn(
          'grid min-w-0 items-start gap-3',
          pinned
            ? 'lg:grid-cols-2'
            : 'lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]'
        )}
      >
        {sides.map(of => (
          <div key={of.name} className="min-w-0 space-y-1">
            {pinned && (
              <p>
                <span className="font-semibold">{of.name.toUpperCase()}</span>{' '}
                {describe(of.name === 'a' && pin ? pin : conditions)}
              </p>
            )}
            <PassMap
              label={t('analysis.explorer.mapOf', {
                n: sliced(of.passes).length,
              })}
              passes={sliced(of.passes)}
              view={view}
              routes={routes}
              directed={directed}
              selected={of === side ? pass?.id : undefined}
              drawing={drawing}
              onSelect={id => review(of.name, id)}
              onDraw={box =>
                drawing &&
                change(drawing, {
                  area: box,
                  outside: routes[0]?.[drawing]?.outside ?? false,
                })
              }
            />
          </div>
        ))}
        {/* Beside one map, or a column each below two. */}
        <div className={pinned ? 'contents' : 'min-w-0 space-y-3'}>
          <div className="min-w-0 space-y-3">
            <PassTable
              sides={sides}
              outcomes={outcomes}
              resultName={resultName}
              result={result}
              reviewed={side.name}
              onSlice={slice}
            />
            {notes.length > 0 && (
              <ul className="space-y-1 text-muted-foreground" role="status">
                {notes.map((note, i) => (
                  <li key={i}>{note}</li>
                ))}
              </ul>
            )}
          </div>
          <div className="min-w-0 space-y-3">
            <div className="space-y-1">
              <p className="font-medium">
                {pinned && side.name.toUpperCase() + ' '}
                {t('analysis.explorer.showing', {
                  shown: list.length,
                  total: side.passes.length,
                })}
              </p>
              {list.length === 0 ? (
                <p className="py-3 text-muted-foreground">
                  {t('analysis.explorer.noMatch')}
                </p>
              ) : (
                <div className="max-h-52 divide-y divide-border overflow-y-auto rounded border border-border">
                  {list.map((of, i) => (
                    <button
                      type="button"
                      key={of.id}
                      aria-current={i === current}
                      onClick={() => setSelected(of.id)}
                      className="flex w-full items-baseline gap-2 px-2 py-1.5 text-start hover:bg-panel-hover aria-current:bg-panel-raised"
                    >
                      <span className="w-14 shrink-0 font-mono tabular-nums text-muted-foreground">
                        {clockText(of)}
                      </span>{' '}
                      <span className="min-w-0 flex-1 truncate">
                        {passerOf(of)}
                      </span>{' '}
                      <span style={{ color: RESULT_COLORS[of.result] }}>
                        {resultText(of)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {pass && (
              <PassDetails
                pass={pass}
                receiver={pass.receiverId && player(pass.receiverId)}
                zones={[zoneText(pass.start), zoneText(pass.end)]}
                clips={side.clipsAt(pass.side, pass.time)}
              />
            )}
            {pass &&
              (toVideo ? (
                <StatsReview
                  // Another set of passes ends the review of the former.
                  key={`${side.name} ${list.map(({ id }) => id).join()}`}
                  title={`${clockText(pass)} ${passerOf(pass)}`}
                  moments={moments}
                  selected={current}
                  onSelect={i => setSelected(list[i]?.id)}
                  onJump={onJump}
                />
              ) : (
                <p className="text-muted-foreground">
                  {t('analysis.stats.noVideo')}
                </p>
              ))}
            {unplayable > 0 && unplayable < list.length && (
              <p className="text-muted-foreground">
                {t('analysis.explorer.unplayable', { n: unplayable })}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function PassDetails({
  pass,
  receiver,
  zones: [from, to],
  clips,
}: {
  pass: Pass
  receiver: string | null
  zones: [string | undefined, string | undefined]
  clips: Annotation[]
}) {
  const { t } = useTranslation()
  const rows: [string, string | null | undefined][] = [
    [t('analysis.explorer.receiver'), receiver],
    [t('analysis.explorer.start'), from],
    [t('analysis.explorer.end'), to],
    [
      t('analysis.explorer.length'),
      pass.length !== null
        ? `${pass.length.toFixed(1)} m` +
          (pass.gain !== null ? ` (${signed(pass.gain, 1)} m)` : '')
        : null,
    ],
    [
      t('timeline.filter.codes'),
      [
        ...new Set(
          clips.map(clip => clip.subcategory || clip.label || clip.category)
        ),
      ].join(', '),
    ],
    [
      t('analysis.explorer.timing'),
      pass.synced ? null : t('analysis.explorer.periodClock'),
    ],
  ]
  const shown = rows.filter(([, value]) => value)
  if (shown.length === 0) return null
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
      {shown.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="min-w-0">{value}</dd>
        </div>
      ))}
    </dl>
  )
}

function PassTable({
  sides,
  outcomes,
  resultName,
  result,
  reviewed,
  onSlice,
}: {
  sides: Side[]
  outcomes: ProviderAnalysisData['passOutcomes']
  resultName: (result: PassResult) => string
  result: PassResult | null
  reviewed: 'a' | 'b'
  onSlice: (side: 'a' | 'b', result: PassResult | null) => void
}) {
  const { t } = useTranslation()
  const compared = sides.length > 1
  const known = outcomes !== 'missing'

  /** One line: each side's text, and B − A where both have a value. */
  const row = (
    name: string,
    value: (side: Side) => number | null,
    text: (side: Side, value: number) => ReactNode,
    difference: (value: number) => string,
    title?: string
  ) => {
    const values = sides.map(value)
    const [a, b] = values
    return (
      <tr key={name} className="border-t border-border">
        <th scope="row" className="text-start font-normal" title={title}>
          {name}
        </th>
        {sides.map((side, i) => {
          const own = values[i]
          return (
            <td key={side.name}>
              {own === null || own === undefined ? '—' : text(side, own)}
            </td>
          )
        })}
        {compared && (
          <td>
            {a === null || a === undefined || b === null || b === undefined
              ? '—'
              : difference(b - a)}
          </td>
        )}
      </tr>
    )
  }
  const slice = (side: Side, of: PassResult | null, value: number) => (
    <button
      type="button"
      className="rounded px-1.5 underline underline-offset-2 hover:bg-muted aria-pressed:bg-primary/20 aria-pressed:no-underline"
      aria-label={[
        compared ? side.name.toUpperCase() : '',
        of ? resultName(of) : t('analysis.explorer.attempts'),
        value,
      ]
        .join(' ')
        .trim()}
      aria-pressed={result === of && side.name === reviewed}
      onClick={() => onSlice(side.name, of)}
    >
      {value}
    </button>
  )
  const whole = (value: number) => signed(value, 0)
  const sample = (n: number) => (
    <span className="text-muted-foreground"> ({n})</span>
  )
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-end tabular-nums [&_td]:py-1 [&_td]:ps-3 [&_th]:py-1">
        {compared && (
          <thead>
            <tr>
              <th />
              {['A', 'B', `B ${MINUS} A`].map(name => (
                <th key={name} scope="col" className="text-end font-semibold">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {row(
            t('analysis.explorer.attempts'),
            side => side.stats.count,
            (side, value) => slice(side, null, value),
            whole
          )}
          {RESULTS.map(of =>
            row(
              resultName(of),
              side => (known || of === 'unknown' ? side.stats[of] : null),
              (side, value) => slice(side, of, value),
              whole,
              of === 'failed' ? t('analysis.explorer.failedHint') : undefined
            )
          )}
          {row(
            t('analysis.explorer.rate'),
            side => side.stats.rate,
            ({ stats }, value) =>
              `${stats.completed}/${stats.completed + stats.failed} (${(100 * value).toFixed(1)}%)`,
            value =>
              `${signed(100 * value, 1)} ${t('analysis.explorer.points')}`,
            t('analysis.explorer.rateHint')
          )}
          {(['length', 'gain'] as const).map(of =>
            row(
              t(`analysis.explorer.mean.${of}`),
              side => side.stats[of].value,
              ({ stats }, value) => (
                <>
                  {of === 'gain' ? signed(value, 1) : value.toFixed(1)} m
                  {sample(stats[of].n)}
                </>
              ),
              value => `${signed(value, 1)} m`,
              t('analysis.explorer.meanHint')
            )
          )}
          {row(
            t('analysis.explorer.time'),
            side => side.seconds,
            (_, value) => duration(value),
            value => (value < 0 ? MINUS : '+') + duration(Math.abs(value)),
            t('analysis.explorer.timeHint')
          )}
          {row(
            t('analysis.explorer.perMinute'),
            side => side.stats.perMinute,
            (_, value) => value.toFixed(2),
            value => signed(value, 2)
          )}
        </tbody>
      </table>
    </div>
  )
}

function duration(seconds: number) {
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}
