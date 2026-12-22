import { Fragment, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { Annotation, ProviderAnalysisData, TeamSide } from '@/lib/bindings'
import { cn } from '@/lib/utils'
import {
  teamLabel,
  teamNamesOf,
} from '@/features/annotation/utils/annotationTeam'
import { Segments } from '@/shared/components/Segments'
import type { useComparison } from '../hooks/useScope'
import {
  eventMoment,
  eventScope,
  type DataClock,
  type EventConditions,
} from '../utils/eventScope'
import {
  ANYWHERE,
  boxText,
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
import { clockLabel, MINUS, signed } from '../utils/stats'
import { Choices } from './Choices'
import { PassMap } from './PassMap'
import { CompareButton } from './ScopeBar'
import { StatsReview } from './StatsReview'

const field =
  'h-8 min-w-0 rounded-md border border-border bg-background px-1.5 text-xs disabled:opacity-40'
const toggle =
  'h-7 rounded-md border border-border px-2 text-xs hover:bg-muted disabled:opacity-40 aria-pressed:border-primary/40 aria-pressed:bg-primary/15'
const MIN_KNOWN = 10

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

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
  onDraw: () => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const name = t(`analysis.explorer.${end}`)
  const box = place && typeof place.area !== 'string' ? place.area : null
  const area = !place
    ? t('analysis.explorer.anywhere')
    : typeof place.area === 'string'
      ? t(`analysis.explorer.zone.${place.area}`)
      : boxText(place.area)
  const zones = (choices: (Zone | null)[]) => (
    <div className="flex flex-wrap gap-1">
      {choices.map(zone => (
        <button
          key={zone}
          type="button"
          className={toggle}
          aria-pressed={zone ? place?.area === zone : !place}
          onClick={() =>
            onChange(zone && { area: zone, outside: place?.outside ?? false })
          }
        >
          {t(
            zone
              ? `analysis.explorer.zone.${zone}`
              : 'analysis.explorer.anywhere'
          )}
        </button>
      ))}
    </div>
  )
  return (
    <Choices
      label={name}
      isLabelled
      text={
        drawing
          ? `${t('analysis.explorer.draw')}…`
          : place?.outside
            ? t('analysis.explorer.outsideOf', { area })
            : area
      }
      disabled={disabled}
      open={open}
      onOpenChange={setOpen}
    >
      {zones([null])}
      {directed ? (
        ZONE_GROUPS.map(({ name: group, zones: choices }) => (
          <div key={group} className="space-y-1">
            <p className="text-muted-foreground">
              {t(`analysis.explorer.${group}`)}
            </p>
            {zones(choices)}
          </div>
        ))
      ) : (
        <p>{t('analysis.explorer.noDirection')}</p>
      )}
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
            className={cn(field, 'h-7 w-13')}
          />
        ))}
        <button className={toggle}>{t('analysis.explorer.apply')}</button>
      </form>
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          className={toggle}
          onClick={() => {
            setOpen(false)
            onDraw()
          }}
        >
          {t('analysis.explorer.draw')}
        </button>
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={!!place?.outside}
            disabled={!place}
            onChange={event =>
              place && onChange({ ...place, outside: event.target.checked })
            }
          />
          {t('analysis.explorer.outside')}
        </label>
      </div>
    </Choices>
  )
}

interface Side {
  name: 'a' | 'b'
  /** The passer does not play for its team. */
  isOther: boolean
  passes: Pass[]
  stats: PassStats
  seconds: number | null
  clipsAt: ReturnType<typeof eventScope>['clipsAt']
}

export function PassWorkspace({
  active,
  data,
  conditions,
  comparison,
  annotations,
  clock,
  toVideo,
  onJump,
}: {
  active: boolean
  data: ProviderAnalysisData
  /** The filter as it applies now: side B. */
  conditions: EventConditions
  comparison: ReturnType<typeof useComparison<EventConditions>>
  annotations: Annotation[]
  clock: DataClock
  /** Data to video seconds; null without a mapping. */
  toVideo: ((time: number) => number) | null
  onJump: () => void
}) {
  const { t } = useTranslation()
  const { pin } = comparison
  const [passer, setPasser] = useState('')
  const [routes, setRoutes] = useState<Route[]>(ANYWHERE)
  const [chosenView, setView] = useState<PassView>('route')
  const [result, setResult] = useState<PassResult | null>(null)
  const [drawing, setDrawing] = useState<RouteEnd | null>(null)
  const [reviewed, setReviewed] = useState<'a' | 'b'>('b')
  const [selected, setSelected] = useState<string>()
  if (!active) return null

  const all = passesOf(data)
  const { homeAttacksRight: directed, passOutcomes: outcomes } = data
  const hasEnds = all.some(pass => pass.end)
  const view = hasEnds ? chosenView : 'start'

  const isInTeam = ({ filter }: EventConditions, side: TeamSide | null) =>
    !filter.team || filter.team === side
  // Both sides share the passer, who need not play for the teams of both.
  const players = new Map<string, { side: TeamSide | null; name: string }>()
  for (const { playerId, side } of all)
    if (
      playerId &&
      !players.has(playerId) &&
      (playerId === passer ||
        isInTeam(conditions, side) ||
        (pin && isInTeam(pin, side)))
    )
      players.set(playerId, {
        side,
        name: providerPlayerLabel(data, playerId),
      })
  const passers = [...players].sort(
    ([, a], [, b]) =>
      (b.side ?? '').localeCompare(a.side ?? '') || a.name.localeCompare(b.name)
  )
  const passerSide = players.get(passer)?.side ?? null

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
      isOther: !!passer && !isInTeam(of, passerSide),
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
  const chosen = list.findIndex(pass => pass.id === selected)
  const pass = list[Math.max(0, chosen)]

  const change = (end: RouteEnd, place: Place | null) => {
    // Two routes are a shortcut; changing an end keeps its first.
    setRoutes([{ ...(routes[0] ?? { start: null, end: null }), [end]: place }])
    setDrawing(null)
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
  const zoneText = (point: Pass['start']) => {
    const zone = point && directed && zoneOf(point)
    return zone ? t(`analysis.explorer.zone.${zone}`) : undefined
  }

  const moments = list.map(of => ({
    ...eventMoment(of.time, of.period, clock, toVideo),
    caption: passerOf(of),
    tag: { text: resultText(of), color: RESULT_COLORS[of.result] },
  }))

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
    outcomes === 'received' && t('analysis.explorer.receivedOnly'),
    outcomes === 'missing' && t('analysis.explorer.noOutcomes'),
    routes.some(route => route.end) &&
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
  ].filter(Boolean)

  return (
    <div className="grid min-w-0 basis-full gap-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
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
        {(['start', 'end'] as const).map(end => (
          <Fragment key={end}>
            {end === 'end' && (
              <span aria-hidden="true" className="rtl:-scale-x-100">
                →
              </span>
            )}
            <PlaceField
              end={end}
              place={routes[0]?.[end] ?? null}
              directed={directed}
              disabled={end === 'end' && !hasEnds}
              drawing={drawing === end}
              onChange={place => change(end, place)}
              onDraw={() => setDrawing(end)}
            />
          </Fragment>
        ))}
        <CompareButton comparison={comparison} live={conditions} />
      </div>
      {hasEnds && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {directed && (
            <div className="flex flex-wrap items-center gap-1.5">
              {(Object.keys(SHORTCUTS) as (keyof typeof SHORTCUTS)[]).map(
                name => {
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
                }
              )}
              {isSwitch && (
                <select
                  className={cn(field, 'h-7')}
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
                  <option value="both">
                    {t('analysis.explorer.bothWays')}
                  </option>
                  <option value="right">
                    {t('analysis.explorer.toRight')}
                  </option>
                  <option value="left">{t('analysis.explorer.toLeft')}</option>
                </select>
              )}
            </div>
          )}
          <Segments
            name="pass-map"
            label={t('analysis.explorer.map')}
            value={view}
            onChange={setView}
            options={(['route', 'start', 'end'] as const).map(of => ({
              value: of,
              label: t(`analysis.explorer.view.${of}`),
            }))}
          />
        </div>
      )}
      <div
        className={cn(
          'grid min-w-0 items-start gap-4',
          pinned ? 'grid-cols-2' : 'grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]'
        )}
      >
        {sides.map(of => (
          <div key={of.name} className="min-w-0 space-y-1">
            {(pinned || of.isOther) && (
              <p>
                {pinned && (
                  <span className="font-semibold">{of.name.toUpperCase()}</span>
                )}{' '}
                {of.isOther && t('analysis.scope.notInTeam')}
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
          {moments.length === 0 ? (
            <p className="py-3 text-muted-foreground">
              {t('analysis.scope.empty')}
            </p>
          ) : (
            <StatsReview
              // Another set of passes ends the review of the former.
              key={`${side.name} ${list.map(({ id }) => id).join()}`}
              moments={moments}
              selected={chosen < 0 ? undefined : chosen}
              onSelect={i => setSelected(list[i]?.id)}
              onJump={onJump}
            >
              {pass && (
                <PassDetails
                  pass={pass}
                  receiver={pass.receiverId && player(pass.receiverId)}
                  zones={[zoneText(pass.start), zoneText(pass.end)]}
                  clips={side.clipsAt(pass.side, pass.time)}
                />
              )}
            </StatsReview>
          )}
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
      pass.length !== null ? `${pass.length.toFixed(1)} m` : null,
    ],
    [
      t('analysis.explorer.gain'),
      pass.gain !== null ? `${signed(pass.gain, 1)} m` : null,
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
          <dd className="min-w-0">
            <bdi>{value}</bdi>
          </dd>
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
    difference: (value: number) => ReactNode,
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
              {own === null || own === undefined ? (
                '—'
              ) : (
                <bdi>{text(side, own)}</bdi>
              )}
            </td>
          )
        })}
        {compared && (
          <td>
            {a === null || a === undefined || b === null || b === undefined ? (
              '—'
            ) : (
              <bdi>{difference(b - a)}</bdi>
            )}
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
          {RESULTS.filter(
            of =>
              of !== 'unknown' ||
              result === of ||
              sides.some(({ stats }) => stats.unknown > 0)
          ).map(of =>
            row(
              resultName(of),
              side => (known || of === 'unknown' ? side.stats[of] : null),
              (side, value) => slice(side, of, value),
              whole,
              of === 'failed' ? t('analysis.explorer.failedHint') : undefined
            )
          )}
          {outcomes === 'recorded' &&
            row(
              t('analysis.explorer.rate'),
              side => side.stats.rate,
              ({ stats }, value) => {
                const n = stats.completed + stats.failed
                const isFew = n < MIN_KNOWN
                return (
                  <span
                    className={isFew ? 'text-muted-foreground' : undefined}
                    title={
                      isFew
                        ? t('analysis.explorer.fewKnown', { n: MIN_KNOWN })
                        : undefined
                    }
                  >
                    {`${stats.completed}/${n} (${(100 * value).toFixed(1)}%)`}
                  </span>
                )
              },
              value => (
                <>
                  <bdi>{signed(100 * value, 1)}</bdi>{' '}
                  {t('analysis.explorer.points')}
                </>
              ),
              t('analysis.explorer.rateHint')
            )}
          {(['length', 'gain'] as const).map(of =>
            row(
              t(`analysis.explorer.mean.${of}`),
              side => side.stats[of].value,
              ({ stats }, value) => (
                <>
                  {of === 'gain' ? signed(value, 1) : value.toFixed(1)} m
                  {stats[of].n !== stats.count && sample(stats[of].n)}
                </>
              ),
              value => `${signed(value, 1)} m`,
              t('analysis.explorer.meanHint')
            )
          )}
          {sides.some(side => side.seconds !== null) && (
            <>
              {row(
                t('analysis.explorer.time'),
                side => side.seconds,
                (_, value) => clockLabel(Math.round(value)),
                value =>
                  (value < 0 ? MINUS : '+') +
                  clockLabel(Math.round(Math.abs(value))),
                t('analysis.explorer.timeHint')
              )}
              {row(
                t('analysis.explorer.perMinute'),
                side => side.stats.perMinute,
                (_, value) => value.toFixed(2),
                value => signed(value, 2),
                t('analysis.explorer.perMinuteHint')
              )}
            </>
          )}
        </tbody>
      </table>
    </div>
  )
}
