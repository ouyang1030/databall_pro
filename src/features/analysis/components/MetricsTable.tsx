import type { ReactNode, RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react'
import { TEAM_COLORS } from '@/features/annotation/utils/annotationTeam'
import { cn } from '@/lib/utils'
import type { PlayerPhysicalMetrics } from '@/lib/bindings'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { providerPlayerLabel, providerTeamLabel } from '../utils/providerLabels'
import type { Sort } from '../utils/sortRows'

const UNKNOWN_COLOR = '#71717A'

export type PlayerKey = Pick<
  PlayerPhysicalMetrics,
  'playerId' | 'teamId' | 'side'
>

interface Column<K> {
  key: K
  label: string
  /** What it is called where its group is not beside it. */
  name?: string
  hint?: string
  /** The speeds it is of, with their colour in the chart. */
  zone?: { color: string; range: string }
}

/** What the lists of all players share. */
export interface PlayerListProps<R extends PlayerKey, K extends string> {
  rows: R[]
  hasTeam: boolean
  sort: Sort<K | 'player' | 'team'>
  onSort: (sort: Sort<K | 'player' | 'team'>) => void
  /** Where the list stood when it was last left. */
  scrollRef: RefObject<number>
  onScroll: (top: number) => void
  onPlayer: (player: PlayerKey) => void
}

/** A line for each player, with numbers in groups that sort it. */
export function MetricsTable<R extends PlayerKey, K extends string>({
  rows,
  hasTeam,
  sort,
  onSort,
  scrollRef,
  onScroll,
  onPlayer,
  groups,
  cell,
  className,
}: PlayerListProps<R, K> & {
  groups: { label: ReactNode; columns: Column<K>[] }[]
  cell: (row: R, key: K) => ReactNode
  className?: string
}) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const columns = groups.flatMap(group => group.columns)

  const header = ({
    key,
    label,
    name = label,
    hint,
    zone,
  }: Column<K | 'player' | 'team'>) => {
    const isText = key === 'player' || key === 'team'
    const isActive = sort.key === key
    const Icon = !isActive
      ? ArrowUpDown
      : sort.isAscending
        ? ArrowUp
        : ArrowDown
    return (
      <th
        key={key}
        scope="col"
        aria-sort={
          !isActive ? 'none' : sort.isAscending ? 'ascending' : 'descending'
        }
        className="p-0 font-medium"
      >
        <button
          type="button"
          title={[t('analysis.metrics.sortBy', { column: name }), hint]
            .filter(Boolean)
            .join('\n')}
          className={cn(
            'w-full px-2.5 py-1.5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset',
            isText ? 'text-start' : 'text-end',
            isActive ? 'text-foreground' : 'text-muted-foreground'
          )}
          // Numbers open with the largest on top, names from A.
          onClick={() =>
            onSort({ key, isAscending: isActive ? !sort.isAscending : isText })
          }
        >
          <span className="inline-flex items-center gap-1">
            {zone && (
              <span
                aria-hidden="true"
                className="size-2 shrink-0 rounded-sm"
                style={{ background: zone.color }}
              />
            )}
            {label}
            <Icon
              className={cn('size-3 shrink-0', !isActive && 'opacity-40')}
              aria-hidden="true"
            />
          </span>
          {zone && (
            <span className="block font-normal whitespace-nowrap">
              {' '}
              <bdi>{zone.range}</bdi>
            </span>
          )}
        </button>
      </th>
    )
  }

  return (
    <div
      ref={element => {
        if (element) element.scrollTop = scrollRef.current
      }}
      onScroll={event => onScroll(event.currentTarget.scrollTop)}
      className={cn(
        'max-h-[calc(100dvh-14rem)] overflow-auto overscroll-contain rounded-md border border-border',
        className
      )}
    >
      <table className="w-full min-w-[760px] text-end text-xs tabular-nums">
        <thead className="sticky top-0 z-10 bg-panel-raised align-top">
          <tr className="[&_th]:px-2.5 [&_th]:pt-1.5 [&_th]:text-center [&_th]:font-medium">
            <td colSpan={hasTeam ? 2 : 1} />
            {groups.map(({ label, columns: { length } }, i) => (
              <th key={i} scope="colgroup" colSpan={length}>
                {label}
              </th>
            ))}
          </tr>
          <tr>
            {header({
              key: 'player',
              label: t('analysis.metrics.table.player'),
            })}
            {hasTeam &&
              header({ key: 'team', label: t('analysis.metrics.table.team') })}
            {columns.map(header)}
          </tr>
        </thead>
        <tbody className="[&_td]:px-2.5 [&_td]:py-1.5">
          {rows.map(row => (
            <tr
              key={`${row.teamId} ${row.playerId}`}
              className="border-t border-border hover:bg-muted/40"
            >
              <th scope="row" className="px-2.5 py-1.5 text-start font-medium">
                <button
                  type="button"
                  className="text-start underline underline-offset-2"
                  onClick={() => onPlayer(row)}
                >
                  {providerPlayerLabel(analysis, row.playerId)}
                </button>
              </th>
              {hasTeam && (
                <td className="text-start">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-full"
                      style={{
                        background: row.side
                          ? TEAM_COLORS[row.side]
                          : UNKNOWN_COLOR,
                      }}
                    />
                    {providerTeamLabel(analysis, row.teamId)}
                  </span>
                </td>
              )}
              {columns.map(({ key }) => (
                <td key={key}>{cell(row, key)}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
