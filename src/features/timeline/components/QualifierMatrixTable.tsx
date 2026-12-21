import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import type { MatrixPlaylistView } from '@/lib/cross-window-sync'
import { trackGroupLabel } from '../utils/groupAnnotations'
import { sameColumn } from '../utils/matrixWindow'
import type { MatrixColumn, QualifierMatrix } from '../utils/qualifierMatrix'

interface QualifierMatrixTableProps {
  matrix: QualifierMatrix
  /** The row control, in the top corner. */
  corner: ReactNode
  playlist: MatrixPlaylistView | null
  /** Why the numbers cannot play now, if they cannot. */
  blockedReason: string | null
  onPlay: (row: string | null, column: MatrixColumn | null) => void
}

const HEAD =
  'sticky z-20 border border-border/60 bg-panel px-2 text-[11px] font-medium text-muted-foreground'
const ROW_HEAD =
  'sticky start-0 h-7 min-w-56 max-w-72 truncate border border-border/60 bg-panel px-2 text-start font-medium text-muted-foreground'

/**
 * The matrix: a row per Timeline row, the total, then a column per qualifier
 * under its group; a total row at the bottom. Its numbers play what they
 * count; zero stays empty.
 */
export function QualifierMatrixTable({
  matrix,
  corner,
  playlist,
  blockedReason,
  onPlay,
}: QualifierMatrixTableProps) {
  const { t } = useTranslation()
  const total = t('matrix.total')
  const ungrouped = t('qualifiers.ungrouped')
  const spans: { group: string | null; count: number }[] = []
  for (const column of matrix.columns) {
    const last = spans[spans.length - 1]
    if (last && last.group === column.group) last.count++
    else spans.push({ group: column.group, count: 1 })
  }
  const cell = {
    playlist,
    blockedReason,
    hint: blockedReason ?? t('matrix.play'),
    onPlay,
  }
  return (
    <table className="border-separate border-spacing-0 text-xs">
      <thead>
        <tr>
          <th
            rowSpan={2}
            className={cn(
              HEAD,
              'start-0 top-0 z-30 min-w-56 max-w-72 py-1 text-start'
            )}
          >
            {corner}
          </th>
          <th rowSpan={2} className={cn(HEAD, 'top-0 h-14 text-end')}>
            {total}
          </th>
          {spans.map(({ group, count }, index) => (
            <th
              key={`${index}:${group ?? ''}`}
              colSpan={count}
              className={cn(HEAD, 'top-0 h-7 max-w-80 truncate text-center')}
              title={group ?? ungrouped}
            >
              {group ?? ungrouped}
            </th>
          ))}
        </tr>
        <tr>
          {matrix.columns.map(column => (
            <th
              key={JSON.stringify([column.group, column.text])}
              className={cn(HEAD, 'top-7 h-7 max-w-40 truncate text-end')}
              title={column.text}
            >
              {column.text}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {matrix.rows.map(row => {
          const label = trackGroupLabel(row.label, t)
          return (
            <tr key={row.key}>
              <th scope="row" className={cn(ROW_HEAD, 'z-10')} title={label}>
                {label}
              </th>
              <MatrixNumber
                {...cell}
                count={row.total}
                row={row.key}
                column={null}
                strong
              />
              {matrix.columns.map((column, index) => (
                <MatrixNumber
                  key={JSON.stringify([column.group, column.text])}
                  {...cell}
                  count={row.counts[index] ?? 0}
                  row={row.key}
                  column={column}
                />
              ))}
            </tr>
          )
        })}
      </tbody>
      <tfoot className="[&_td]:sticky [&_td]:bottom-0 [&_td]:z-10 [&_td]:bg-panel">
        <tr>
          <th scope="row" className={cn(ROW_HEAD, 'bottom-0 z-20')}>
            {total}
          </th>
          <MatrixNumber
            {...cell}
            count={matrix.total}
            row={null}
            column={null}
            strong
          />
          {matrix.columns.map((column, index) => (
            <MatrixNumber
              key={JSON.stringify([column.group, column.text])}
              {...cell}
              count={matrix.totals[index] ?? 0}
              row={null}
              column={column}
              strong
            />
          ))}
        </tr>
      </tfoot>
    </table>
  )
}

interface MatrixNumberProps {
  count: number
  /** A row's key, or null for the total row. */
  row: string | null
  /** A qualifier, or null for the total column. */
  column: MatrixColumn | null
  strong?: boolean
  playlist: MatrixPlaylistView | null
  blockedReason: string | null
  hint: string
  onPlay: (row: string | null, column: MatrixColumn | null) => void
}

/** A matrix number, which plays the annotations it counts. */
function MatrixNumber({
  count,
  row,
  column,
  strong = false,
  playlist,
  blockedReason,
  hint,
  onPlay,
}: MatrixNumberProps) {
  const playing =
    !!playlist &&
    (playlist.row?.key ?? null) === row &&
    sameColumn(playlist.column, column)
  return (
    <td
      className={cn(
        'h-7 border border-border/60 p-0 text-end tabular-nums',
        strong && 'font-medium'
      )}
    >
      {count > 0 && (
        <button
          type="button"
          disabled={!!blockedReason}
          title={hint}
          aria-pressed={playing}
          onClick={() => onPlay(row, column)}
          className={cn(
            'h-full w-full cursor-pointer px-2 text-end hover:bg-accent hover:text-accent-foreground',
            'disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent disabled:hover:text-inherit',
            'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
            playing && 'bg-primary/15 text-primary hover:bg-primary/20'
          )}
        >
          {count}
        </button>
      )}
    </td>
  )
}
