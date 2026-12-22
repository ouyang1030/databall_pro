import { useState, type ReactNode } from 'react'
import { Info } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { sourceName } from '@/features/timeline/utils/filterText'
import type { PlayerScope, TeamSide } from '@/lib/bindings'
import { Segments } from '@/shared/components/Segments'
import { clipMoments, usePlayerAnalysis } from '../hooks/usePlayerAnalysis'
import type { PlayerScopeState } from '../hooks/useScope'
import {
  clockLabel,
  MINUS,
  signed,
  tenthsLabel,
  type Moment,
} from '../utils/stats'
import { CompareButton } from './ScopeBar'
import { StatsReview } from './StatsReview'

const KINDS = ['ACC', 'DEC', 'COD'] as const
type Kind = (typeof KINDS)[number]

interface Props {
  playerId: string
  side: TeamSide | null
  scope: PlayerScopeState
  onJump: () => void
}

interface Row {
  name: string
  of: PlayerScope
  /** Why it holds nothing, where the conditions say so. */
  reason?: string
}

/** The time in which a kind of action could be found. */
const searched = (of: PlayerScope, kind: Kind) =>
  kind === 'COD' ? of.turnSeconds : of.accelerationSeconds
const countOf = (of: PlayerScope, kind: Kind) =>
  of.actions.filter(action => action.kind === kind).length

/** One player's running in the chosen time, phase by phase, and its clips. */
export function PlayerAnalysisPanel({ playerId, side, scope, onJump }: Props) {
  const { t } = useTranslation()
  const [rate, setRate] = useState<'rate' | 'total'>('rate')
  const [chosen, setChosen] = useState<{
    key: string
    i: number
    kind?: Kind
  }>()
  const { key, data, error, sides, phases, clock, extent } = usePlayerAnalysis(
    scope,
    playerId,
    side,
    null
  )
  const { pin } = scope.comparison
  const live = sides.at(-1)
  const fast = `${t('analysis.metrics.table.hsr')} + ${t('analysis.metrics.table.sprint')}`

  const names = [
    ...(pin ? ['A', 'B'] : [t('analysis.filter.all')]),
    ...phases.map(({ source, name }) =>
      source === null ? name : `${sourceName(source, t)}: ${name}`
    ),
  ]
  const rows = (data?.rows ?? []).map((of, i): Row => {
    const from = sides[i]
    return {
      name: names[i] ?? '',
      of,
      reason: from?.isOther
        ? t('analysis.scope.notInTeam')
        : from?.union.length === 0
          ? t('analysis.scope.empty')
          : undefined,
    }
  })
  const detail = chosen?.key === key ? chosen : undefined
  const reviewed = detail && rows[detail.i]?.of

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

  if (error) return <p role="alert">{error}</p>
  if (!data)
    return (
      <p className="py-12 text-center text-sm text-muted-foreground">
        {t('analysis.metrics.loading')}
      </p>
    )
  if (data.needsConfirmation)
    return (
      <button
        type="button"
        className="w-fit rounded border border-border px-2 py-1 text-xs hover:bg-muted"
        onClick={() => scope.setConfirmCsv(true)}
      >
        {t('analysis.player.csv')}
      </button>
    )
  return (
    <div className="grid min-w-0 gap-4 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Segments
          name="distance-unit"
          label={t('analysis.player.distance')}
          value={rate}
          onChange={setRate}
          options={[
            { value: 'rate', label: 'm/min' },
            { value: 'total', label: 'm' },
          ]}
        />
        <CompareButton comparison={scope.comparison} live={scope.live} />
      </div>
      <PhysicalRows
        rows={rows}
        compared={!!pin}
        isRate={rate === 'rate'}
        fast={fast}
        hint={[
          t('analysis.player.method'),
          `${data.hz.toFixed(1)} Hz`,
          data.rejectedPeriods.length > 0 &&
            t('analysis.player.rejected', {
              periods: data.rejectedPeriods.join(', '),
            }),
        ]
          .filter(Boolean)
          .join('\n')}
        chosen={detail}
        onChoose={(i, kind) => setChosen({ key, i, kind })}
      />
      {live?.overlap && (
        <p className="text-muted-foreground">{t('analysis.player.overlap')}</p>
      )}
      {!!live?.skipped && (
        <p className="text-muted-foreground">
          {t('analysis.explorer.skipped', { n: live.skipped })}
        </p>
      )}
      {detail && moments.length > 0 && (
        <StatsReview
          key={JSON.stringify(detail)}
          isWide
          moments={moments}
          onJump={onJump}
        />
      )}
    </div>
  )
}

function PhysicalRows({
  rows,
  compared,
  isRate,
  fast,
  hint,
  chosen,
  onChoose,
}: {
  rows: Row[]
  /** The first two rows are A and B; their difference follows. */
  compared: boolean
  isRate: boolean
  fast: string
  hint: string
  chosen: { i: number; kind?: Kind } | undefined
  onChoose: (i: number, kind?: Kind) => void
}) {
  const { t } = useTranslation()
  const distance = (of: PlayerScope, metres: number) =>
    of.seconds ? (isRate ? (60 * metres) / of.seconds : metres) : null
  /** Why there is no count of a kind of action. */
  const missing = ({ of, reason }: Row) =>
    reason ??
    t(
      !of.seconds
        ? 'analysis.player.noTracking'
        : of.rejectedSeconds > 0
          ? 'analysis.player.noCadence'
          : 'analysis.player.noWindow'
    )
  const open = (
    i: number,
    kind: Kind | undefined,
    text: ReactNode,
    on: boolean
  ) => (
    <button
      type="button"
      disabled={!on}
      aria-pressed={chosen?.i === i && chosen.kind === kind}
      className="rounded px-1 text-start underline-offset-2 enabled:underline enabled:hover:bg-muted aria-pressed:bg-primary/20"
      onClick={() => onChoose(i, kind)}
    >
      {text}
    </button>
  )

  const [a, b] = rows
  /** B − A, where both have a value. */
  const difference = (
    value: (of: PlayerScope) => number | null,
    text: (value: number) => string
  ) => {
    const [from, to] = [a && value(a.of), b && value(b.of)]
    return typeof from === 'number' && typeof to === 'number' ? (
      <bdi>{text(to - from)}</bdi>
    ) : (
      '—'
    )
  }
  const tenths = (value: number) => signed(value, 1)

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-end tabular-nums [&_td]:px-3 [&_td]:py-1.5 [&_th]:px-3 [&_th]:py-1 [&_th]:font-medium">
        <thead className="align-bottom">
          <tr>
            <td colSpan={4} />
            <th colSpan={3} scope="colgroup" className="text-center">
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
                  {hint}
                </TooltipContent>
              </Tooltip>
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
          {rows.flatMap((row, i) => {
            const { name, of } = row
            const text = (metres: number) =>
              distance(of, metres)?.toFixed(1) ?? '—'
            const line = (
              <tr className="border-t border-border" key={i}>
                <th scope="row" className="text-start">
                  {open(i, undefined, name, of.clips.length > 0)}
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
                          {missing(row)}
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
                      {open(i, kind, n, n > 0)}
                    </td>
                  )
                })}
              </tr>
            )
            if (!compared || i !== 1) return [line]
            return [
              line,
              <tr
                className="border-y border-border bg-muted/40"
                key="difference"
              >
                <th scope="row" className="text-start">
                  <bdi className="px-1">B {MINUS} A</bdi>
                </th>
                <td>
                  {difference(
                    of => of.seconds,
                    value =>
                      (value < 0 ? MINUS : '+') +
                      clockLabel(Math.round(Math.abs(value)))
                  )}
                </td>
                <td>{difference(of => distance(of, of.metres), tenths)}</td>
                <td>{difference(of => distance(of, of.fastMetres), tenths)}</td>
                {KINDS.map(kind => (
                  <td key={kind}>
                    {difference(
                      of => (searched(of, kind) ? countOf(of, kind) : null),
                      value => signed(value, 0)
                    )}
                  </td>
                ))}
              </tr>,
            ]
          })}
        </tbody>
      </table>
    </div>
  )
}
