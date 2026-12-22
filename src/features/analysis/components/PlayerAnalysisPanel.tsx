import { Fragment, useState, type ReactNode } from 'react'
import { Info } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { sourceName } from '@/features/timeline/utils/filterText'
import type { PlayerScope } from '@/lib/bindings'
import { Segments } from '@/shared/components/Segments'
import {
  clipMoments,
  emptyReason,
  usePlayerAnalysis,
  type AnalyzedSide,
} from '../hooks/usePlayerAnalysis'
import type {
  ComparedSide,
  PlayerComparison,
} from '../hooks/usePlayerComparison'
import { difference, type Player } from '../utils/playerComparison'
import {
  clockLabel,
  MINUS,
  signed,
  tenthsLabel,
  type Moment,
} from '../utils/stats'
import { ComparisonHead } from './PlayerComparison'
import { StatsReview } from './StatsReview'

const KINDS = ['ACC', 'DEC', 'COD'] as const
type Kind = (typeof KINDS)[number]

interface Props {
  player: Player
  comparison: PlayerComparison
  onJump: () => void
}

interface Row {
  name: string
  of: PlayerScope
  /** Why it holds nothing, where the conditions say so. */
  reason?: string
}

/** What is looked at: the clips of a row, or its actions of one kind. */
interface Chosen {
  /** Of the question that the row answers. */
  key: string | null
  side: 'first' | 'second'
  /** The whole time, then its phases. */
  i: number
  kind?: Kind
}

/** The time in which a kind of action could be found. */
const searched = (of: PlayerScope, kind: Kind) =>
  kind === 'COD' ? of.turnSeconds : of.accelerationSeconds
const countOf = (of: PlayerScope, kind: Kind) =>
  of.actions.filter(action => action.kind === kind).length
/** Null where nothing was tracked. */
const distanceOf = (of: PlayerScope, metres: number, isRate: boolean) =>
  of.seconds ? (isRate ? (60 * metres) / of.seconds : metres) : null

/** One player's running in the chosen time, or that of two sides, and the
 *  clips behind it. */
export function PlayerAnalysisPanel({ player, comparison, onJump }: Props) {
  const { t } = useTranslation()
  const { scope } = comparison
  const [rate, setRate] = useState<'rate' | 'total'>('rate')
  const [chosen, setChosen] = useState<Chosen>()
  const compared = comparison.sides
  const { first, second, isSameData, isOwnTime, clock, extent } =
    usePlayerAnalysis(
      scope,
      null,
      compared?.[0] ?? { player, conditions: scope.live },
      compared?.[1]
    )
  const answers = { first, second }
  const fast = `${t('analysis.metrics.table.hsr')} + ${t('analysis.metrics.table.sprint')}`

  // Another question ends the review of the last one.
  const detail =
    chosen && answers[chosen.side]?.key === chosen.key ? chosen : undefined
  if (chosen && !detail) setChosen(undefined)
  const source = detail && answers[detail.side]
  const phase = detail?.i ? source?.phases[detail.i - 1] : undefined
  const reviewed = detail?.i ? phase?.of : source?.whole

  const phaseName = ({ source, name }: AnalyzedSide['phases'][number]) =>
    source === null ? name : `${sourceName(source, t)}: ${name}`
  const phaseRows = ({ phases }: AnalyzedSide): Row[] =>
    phases.flatMap(phase =>
      phase.of ? [{ name: phaseName(phase), of: phase.of }] : []
    )

  /** The clip runs up to 3 s before and after the peak, inside the period. */
  const actionMoments = (of: PlayerScope, kind: Kind): Moment[] =>
    of.actions
      .filter(action => action.kind === kind)
      .map(({ startMs, endMs, peakMs, value, speeds }) => {
        const peak = peakMs / 1000
        const from =
          clock.starts.filter(([, start]) => start <= peak).at(-1)?.[1] ??
          extent?.startTimestamp ??
          0
        const to =
          clock.starts.find(([, start]) => start > peak)?.[1] ??
          extent?.endTimestamp ??
          Infinity
        const at = (time: number) => (clock.toVideo ? clock.toVideo(time) : NaN)
        const amount = value.toFixed(speeds ? 1 : 2).replace('-', MINUS)
        return {
          start: at(Math.max(from, Math.min(startMs / 1000, peak - 3))),
          end: at(Math.min(to, Math.max(endMs / 1000, peak + 3))),
          clock: tenthsLabel(clock.toVideo ? at(peak) : peak),
          caption: speeds
            ? `${amount}°, ${speeds.map(v => v.toFixed(1)).join(' → ')} m/s`
            : `${amount} m/s², ${((endMs - startMs) / 1000).toFixed(2)} s`,
        }
      })
  const moments = !reviewed
    ? []
    : detail?.kind
      ? actionMoments(reviewed, detail.kind)
      : clipMoments(
          [...reviewed.clips].sort((a, b) => b.fastMetres - a.fastMetres),
          clock.toVideo,
          clip => `, ${fast} ${clip.fastMetres.toFixed(1)} m`
        )
  const review = detail && moments.length > 0 && (
    <StatsReview
      key={JSON.stringify(detail)}
      isWide
      moments={moments}
      onJump={onJump}
    >
      {/* Of two sides, the one looked at. */}
      {compared && (
        <p className="font-medium">
          {[
            compared[detail.side === 'first' ? 0 : 1].name,
            phase && phaseName(phase),
            detail.kind && t(`analysis.player.kind.${detail.kind}`),
          ]
            .filter(Boolean)
            .join(', ')}
        </p>
      )}
    </StatsReview>
  )

  const data = first.data ?? second?.data
  const confirmation = (first.data?.needsConfirmation ||
    second?.data?.needsConfirmation) && (
    <button
      type="button"
      className="w-fit rounded border border-border px-2 py-1 text-xs hover:bg-muted"
      onClick={() => scope.setConfirmCsv(true)}
    >
      {t('analysis.player.csv')}
    </button>
  )
  const unit = (names: Record<typeof rate, string>) => (
    <Segments
      name="distance-unit"
      label={t('analysis.player.distance')}
      value={rate}
      onChange={setRate}
      options={[
        { value: 'rate', label: names.rate },
        { value: 'total', label: names.total },
      ]}
    />
  )
  const experimental = data && (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1 rounded px-1 text-muted-foreground"
        >
          {t('analysis.player.experimental')}
          <Info className="size-3" aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm text-start whitespace-pre-line">
        {[
          t('analysis.player.method'),
          `${data.hz.toFixed(1)} Hz`,
          data.rejectedPeriods.length > 0 &&
            t('analysis.player.rejected', {
              periods: data.rejectedPeriods.join(', '),
            }),
        ]
          .filter(Boolean)
          .join('\n')}
      </TooltipContent>
    </Tooltip>
  )
  const overlap = (
    <p className="text-muted-foreground">{t('analysis.player.overlap')}</p>
  )
  const skipped = (n: number) => t('analysis.explorer.skipped', { n })
  const table = (side: Chosen['side'], rows: Row[], from: number) => (
    <PhysicalRows
      rows={rows}
      isRate={rate === 'rate'}
      fast={fast}
      experimental={experimental}
      chosen={
        detail?.side === side
          ? { i: detail.i - from, kind: detail.kind }
          : undefined
      }
      onChoose={(i, kind) =>
        setChosen({ key: answers[side]?.key ?? null, side, i: i + from, kind })
      }
    />
  )

  if (compared && second) {
    const both = [
      { id: 'first', side: compared[0], of: first },
      { id: 'second', side: compared[1], of: second },
    ] as const
    return (
      <div className="grid min-w-0 gap-4 text-xs">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {confirmation ||
            unit({
              rate: t('analysis.compare.perMinute'),
              total: t('analysis.compare.total'),
            })}
          {isOwnTime && (
            <p className="text-muted-foreground">
              {t('analysis.compare.ownTime')}
            </p>
          )}
        </div>
        <ComparedRows
          comparison={comparison}
          sides={compared}
          answers={[first, second]}
          isSameData={isSameData}
          isRate={rate === 'rate'}
          fast={fast}
          experimental={experimental}
          notes={both.map(({ of }) =>
            [emptyReason(of, t) ?? of.error, of.skipped && skipped(of.skipped)]
              .filter(Boolean)
              .join('\n')
          )}
          chosen={detail}
          onChoose={(i, kind) => {
            const { id, of } = both[i]
            setChosen({ key: of.key, side: id, i: 0, kind })
          }}
        />
        {both.map(
          ({ id, side, of }) =>
            of.phases.length > 0 && (
              <details key={id} className="min-w-0">
                <summary className="w-fit cursor-pointer rounded px-1 font-medium">
                  {t('analysis.compare.phases', { name: side.name })}
                </summary>
                <div className="space-y-2 pt-2">
                  {table(id, phaseRows(of), 1)}
                  {of.overlap && overlap}
                </div>
              </details>
            )
        )}
        {review}
      </div>
    )
  }

  if (first.error) return <p role="alert">{first.error}</p>
  if (!first.data)
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">
        {t('analysis.metrics.loading')}
      </p>
    )
  if (confirmation) return confirmation
  return (
    <div className="grid min-w-0 gap-4 text-xs">
      <div>{unit({ rate: 'm/min', total: 'm' })}</div>
      {table(
        'first',
        [
          ...(first.whole
            ? [
                {
                  name: t('analysis.filter.all'),
                  of: first.whole,
                  reason: emptyReason(first, t),
                },
              ]
            : []),
          ...phaseRows(first),
        ],
        0
      )}
      {first.overlap && overlap}
      {!!first.skipped && (
        <p className="text-muted-foreground">{skipped(first.skipped)}</p>
      )}
      {review}
    </div>
  )
}

/** A number that opens what is behind it. */
function Opens({
  isOpen,
  isEmpty,
  onOpen,
  children,
}: {
  isOpen: boolean
  isEmpty: boolean
  onOpen: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      disabled={isEmpty}
      aria-pressed={isOpen}
      className="rounded px-1 text-start underline-offset-2 enabled:underline enabled:hover:bg-muted aria-pressed:bg-primary/20"
      onClick={onOpen}
    >
      {children}
    </button>
  )
}

/** Why there is no count of a kind of action. */
const uncounted = (of: PlayerScope) =>
  !of.seconds
    ? 'analysis.player.noTracking'
    : of.rejectedSeconds > 0
      ? 'analysis.player.noCadence'
      : 'analysis.player.noWindow'

/** The whole time and its phases, a line for each. */
function PhysicalRows({
  rows,
  isRate,
  fast,
  experimental,
  chosen,
  onChoose,
}: {
  rows: Row[]
  isRate: boolean
  fast: string
  experimental: ReactNode
  chosen: Pick<Chosen, 'i' | 'kind'> | undefined
  onChoose: (i: number, kind?: Kind) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-end tabular-nums [&_td]:px-3 [&_td]:py-1.5 [&_th]:px-3 [&_th]:py-1 [&_th]:font-medium">
        <thead className="align-bottom">
          <tr>
            <td colSpan={4} />
            <th colSpan={3} scope="colgroup" className="text-center">
              {experimental}
            </th>
          </tr>
          <tr>
            <td />
            <th scope="col">{t('analysis.player.validTime')}</th>
            <th scope="col">{t('analysis.player.distance')}</th>
            <th scope="col">
              {fast}
              <span className="block font-normal text-muted-foreground">
                <bdi>{t('analysis.metrics.zones.fast')}</bdi>
              </span>
            </th>
            {KINDS.map(kind => (
              <th key={kind} scope="col">
                {t(`analysis.player.kind.${kind}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ name, of, reason }, i) => {
            const text = (metres: number) =>
              distanceOf(of, metres, isRate)?.toFixed(1) ?? '—'
            return (
              <tr className="border-t border-border" key={i}>
                <th scope="row" className="text-start">
                  <Opens
                    isOpen={chosen?.i === i && !chosen.kind}
                    isEmpty={of.clips.length === 0}
                    onOpen={() => onChoose(i)}
                  >
                    {name}
                  </Opens>
                </th>
                <td>{tenthsLabel(of.seconds)}</td>
                <td>{text(of.metres)}</td>
                <td>{text(of.fastMetres)}</td>
                {KINDS.map(kind => {
                  const seconds = searched(of, kind)
                  if (!seconds)
                    return (
                      <td key={kind}>
                        —{' '}
                        <span className="text-muted-foreground">
                          {reason ?? t(uncounted(of))}
                        </span>
                      </td>
                    )
                  const n = countOf(of, kind)
                  return (
                    <td
                      key={kind}
                      title={t('analysis.player.searched', {
                        time: tenthsLabel(seconds),
                      })}
                    >
                      <Opens
                        isOpen={chosen?.i === i && chosen.kind === kind}
                        isEmpty={n === 0}
                        onOpen={() => onChoose(i, kind)}
                      >
                        {n}
                      </Opens>
                    </td>
                  )
                })}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

/** A line for each measure: both sides and the second minus the first. */
function ComparedRows({
  comparison,
  sides,
  answers,
  isSameData,
  isRate,
  fast,
  experimental,
  notes,
  chosen,
  onChoose,
}: {
  comparison: PlayerComparison
  sides: [ComparedSide, ComparedSide]
  answers: [AnalyzedSide, AnalyzedSide]
  isSameData: boolean
  isRate: boolean
  fast: string
  experimental: ReactNode
  /** Why a side holds nothing, or less. */
  notes: string[]
  chosen: Chosen | undefined
  onChoose: (side: 0 | 1, kind?: Kind) => void
}) {
  const { t } = useTranslation()
  const isLoading = answers.some(({ data, error }) => !data && !error)
  /** `opens` is what a side's number stands for: its clips or actions. */
  const line = (
    name: ReactNode,
    value: (of: PlayerScope) => number | null,
    text: (value: number) => string,
    change: (value: number) => string,
    opens?: 'clips' | Kind
  ) => {
    const kind = opens === 'clips' ? undefined : opens
    const cell = (i: 0 | 1) => {
      const { whole: of, data, error } = answers[i]
      if (!of)
        // An answer without a row waits for the units of a CSV.
        return data || error
          ? '—'
          : opens === 'clips' && (
              <span className="text-muted-foreground">
                {t('analysis.metrics.loading')}
              </span>
            )
      const own = value(of)
      if (own === null)
        return (
          <>
            —{' '}
            {of.seconds > 0 && (
              <span className="text-muted-foreground">{t(uncounted(of))}</span>
            )}
          </>
        )
      if (!opens) return text(own)
      return (
        <Opens
          isOpen={
            chosen?.side === (i ? 'second' : 'first') &&
            chosen.i === 0 &&
            chosen.kind === kind
          }
          isEmpty={(kind ? own : of.clips.length) === 0}
          onOpen={() => onChoose(i, kind)}
        >
          {text(own)}
        </Opens>
      )
    }
    const [a, b] = answers.map(({ whole }) => whole && value(whole))
    const apart = isSameData ? difference(a, b) : null
    return (
      <tr className="border-t border-border">
        <th scope="row" className="text-start font-medium">
          {name}
        </th>
        {([0, 1] as const).map(i => {
          const of = answers[i].whole
          const time = of && kind && searched(of, kind)
          return (
            <td
              key={i}
              title={
                time
                  ? t('analysis.player.searched', { time: tenthsLabel(time) })
                  : undefined
              }
            >
              {cell(i)}
            </td>
          )
        })}
        <td className="bg-muted/40">
          {apart === null ? !isLoading && '—' : <bdi>{change(apart)}</bdi>}
        </td>
      </tr>
    )
  }
  const distance = (name: ReactNode, metres: (of: PlayerScope) => number) =>
    line(
      <>
        {name}{' '}
        <bdi className="font-normal text-muted-foreground">
          {isRate ? 'm/min' : 'm'}
        </bdi>
      </>,
      of => distanceOf(of, metres(of), isRate),
      value => value.toFixed(1),
      value => signed(value, 1)
    )
  return (
    <div className="overflow-x-auto">
      <table className="w-full max-w-4xl table-fixed text-end tabular-nums [&_td]:px-3 [&_td]:py-1.5 [&_td>button]:-me-1 [&_th]:px-3 [&_th]:py-1">
        <ComparisonHead comparison={comparison} sides={sides} notes={notes} />
        <tbody>
          {line(
            t('analysis.player.validTime'),
            of => of.seconds || null,
            value => clockLabel(Math.round(value)),
            value => {
              const whole = Math.round(value)
              return (whole > 0 ? '+' : '') + clockLabel(whole)
            },
            'clips'
          )}
          {distance(t('analysis.player.distance'), of => of.metres)}
          {distance(
            <span title={t('analysis.metrics.zones.fast')}>{fast}</span>,
            of => of.fastMetres
          )}
        </tbody>
        <tbody>
          <tr className="border-t border-border">
            <th
              colSpan={4}
              scope="rowgroup"
              className="text-start [&>button]:-ms-1"
            >
              {experimental}
            </th>
          </tr>
          {KINDS.map(kind => (
            <Fragment key={kind}>
              {line(
                t(`analysis.player.kind.${kind}`),
                of => (searched(of, kind) ? countOf(of, kind) : null),
                String,
                value => signed(value, 0),
                kind
              )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  )
}
