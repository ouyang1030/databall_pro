import type {
  Annotation,
  CodeButton,
  CodeWindowLayout,
  FifaRowKind,
} from '@/lib/bindings'
import {
  FIFA_CODER_ID,
  FIFA_PHASES_IN_POSSESSION,
  FIFA_PHASES_OUT_OF_POSSESSION,
  fifaRowKind,
  fifaRowType,
} from '@/features/annotation/utils/fifaRows'

/** A generated FIFA template's `version` is this prefix and its kind. */
const VERSION_PREFIX = 'fifa-'
/** Player buttons per team: `home1` … `home12`, `away1` … `away12`. */
export const FIFA_PLAYERS_PER_TEAM = 12

const MARGIN = 1.5
const GAP = 0.6
const HEADER_COLOR = '#64748B'
const COLORS = {
  inPossession: '#10B981',
  outOfPossession: '#F43F5E',
  event: '#6366F1',
  // The Pitch's team colors.
  home: '#EF4444',
  away: '#3B82F6',
}
const QUALIFIER_COLORS = [
  '#8B5CF6',
  '#F59E0B',
  '#06B6D4',
  '#EC4899',
  '#84CC16',
  '#F97316',
  '#14B8A6',
  '#A855F7',
]

/** Whether a layout is a generated FIFA template rather than the user's own. */
export function isFifaLayout(layout: CodeWindowLayout | null): boolean {
  return layout?.version.startsWith(VERSION_PREFIX) ?? false
}

/** The section and row headers a template is written with, in the UI language. */
export interface FifaTemplateHeaders {
  inPossession: string
  outOfPossession: string
  events: string
  home: string
  away: string
  ungrouped: string
}

interface QualifierGroupValues {
  group: string | null
  values: string[]
}

const byName = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true })

/**
 * The qualifier groups of `annotations` and their values, by name. With
 * `openingOnly`, only the groups an annotation's qualifiers open with: the
 * import writes each FIFA label before its attributes, so these are the
 * labels' groups.
 */
function qualifierGroups(
  annotations: Annotation[],
  openingOnly: boolean
): QualifierGroupValues[] {
  const opening = new Set(annotations.map(a => a.qualifiers[0]?.group ?? null))
  const groups = new Map<string | null, Set<string>>()
  for (const annotation of annotations) {
    for (const { group, text } of annotation.qualifiers) {
      if (openingOnly && !opening.has(group)) continue
      const values = groups.get(group) ?? new Set<string>()
      values.add(text)
      groups.set(group, values)
    }
  }
  return [...groups]
    .map(([group, values]) => ({ group, values: [...values].sort(byName) }))
    .sort((a, b) =>
      a.group === null ? 1 : b.group === null ? -1 : byName(a.group, b.group)
    )
}

interface Block {
  header: string
  color: string
  labels: string[]
  /** Qualifier buttons of this group; absent for code buttons. */
  qualifierGroup?: string | null
  perRow: number
}

const rounded = (value: number) => Math.round(value * 100) / 100

/**
 * Buttons for `blocks`, each a header beside its buttons in rows of its
 * `perRow`, stacked top to bottom in `columns` columns between `top` and
 * `bottom`, and where they end.
 */
function placeBlocks(
  blocks: Block[],
  options: {
    top: number
    bottom: number
    columns: number
    headerShare: number
    maxRowHeight: number
    idPrefix: string
  }
): { buttons: CodeButton[]; bottom: number } {
  const rowsOf = (block: Block) =>
    Math.max(1, Math.ceil(block.labels.length / block.perRow))
  const totalRows = blocks.reduce((sum, block) => sum + rowsOf(block), 0)
  // Contiguous columns of about equal rows, so the blocks read in order.
  const columns: Block[][] = [[]]
  let rowsSoFar = 0
  for (const block of blocks) {
    const column = columns[columns.length - 1] as Block[]
    if (
      column.length > 0 &&
      columns.length < options.columns &&
      rowsSoFar >= (totalRows * columns.length) / options.columns
    )
      columns.push([block])
    else column.push(block)
    rowsSoFar += rowsOf(block)
  }
  const maxRows = Math.max(
    ...columns.map(column =>
      column.reduce((sum, block) => sum + rowsOf(block), 0)
    )
  )
  const rowHeight = Math.min(
    options.maxRowHeight,
    (options.bottom - options.top - (maxRows - 1) * GAP) / maxRows
  )
  const columnWidth =
    (100 - 2 * MARGIN - (options.columns - 1) * 2 * GAP) / options.columns
  const headerWidth = columnWidth * options.headerShare
  const buttons: CodeButton[] = []
  let end = options.top
  const button = (
    fields: Pick<
      CodeButton,
      'label' | 'color' | 'x' | 'y' | 'width' | 'height'
    >,
    kind: Pick<CodeButton, 'category' | 'buttonType' | 'qualifierGroup'>
  ) =>
    buttons.push({
      id: `${options.idPrefix}-${buttons.length + 1}`,
      ...fields,
      x: rounded(fields.x),
      y: rounded(fields.y),
      width: rounded(fields.width),
      height: rounded(fields.height),
      subcategory: null,
      parentId: null,
      shortcut: null,
      zIndex: 0,
      ...kind,
    })
  columns.forEach((column, columnIndex) => {
    const x = MARGIN + columnIndex * (columnWidth + 2 * GAP)
    let y = options.top
    for (const block of column) {
      const rows = rowsOf(block)
      button(
        {
          label: block.header,
          color: HEADER_COLOR,
          x,
          y,
          width: headerWidth,
          height: rows * rowHeight + (rows - 1) * GAP,
        },
        { category: '', buttonType: 'text' }
      )
      const itemsX = x + headerWidth + GAP
      const itemWidth =
        (columnWidth - headerWidth - GAP - (block.perRow - 1) * GAP) /
        block.perRow
      block.labels.forEach((label, index) => {
        const row = Math.floor(index / block.perRow)
        const position = index % block.perRow
        button(
          {
            label,
            color: block.color,
            x: itemsX + position * (itemWidth + GAP),
            y: y + row * (rowHeight + GAP),
            width: itemWidth,
            height: rowHeight,
          },
          block.qualifierGroup === undefined
            ? { category: label, buttonType: 'tag' }
            : {
                category: '',
                buttonType: 'qualifier',
                qualifierGroup: block.qualifierGroup,
              }
        )
      })
      y += rows * (rowHeight + GAP)
    }
    end = Math.max(end, y - GAP)
  })
  return { buttons, bottom: end }
}

/**
 * A Code Window template of FIFA's scheme for one kind of row, built from the
 * project's FIFA annotations: the ten phases, the event types, or players
 * `home1` … `home12` and `away1` … `away12` — none of them split by team —
 * above qualifier buttons for the qualifiers FIFA gave that kind of row. Code
 * buttons record their own name as category and label. For players only the
 * labels' groups become buttons; their attributes stay on the imported
 * annotations.
 */
export function buildFifaLayout(
  kind: FifaRowKind,
  annotations: Annotation[],
  headers: FifaTemplateHeaders
): CodeWindowLayout {
  const ofKind = annotations.filter(
    a => a.coderId === FIFA_CODER_ID && fifaRowKind(a.category) === kind
  )
  const players = (side: 'home' | 'away') =>
    Array.from({ length: FIFA_PLAYERS_PER_TEAM }, (_, n) => `${side}${n + 1}`)
  const codeBlocks: Block[] =
    kind === 'phase'
      ? [
          {
            header: headers.inPossession,
            color: COLORS.inPossession,
            labels: FIFA_PHASES_IN_POSSESSION,
            perRow: 5,
          },
          {
            header: headers.outOfPossession,
            color: COLORS.outOfPossession,
            labels: FIFA_PHASES_OUT_OF_POSSESSION,
            perRow: 5,
          },
        ]
      : kind === 'event'
        ? [
            {
              header: headers.events,
              color: COLORS.event,
              labels: [
                ...new Set(ofKind.map(a => fifaRowType(a.category))),
              ].sort(byName),
              perRow: 7,
            },
          ]
        : [
            {
              header: headers.home,
              color: COLORS.home,
              labels: players('home'),
              perRow: FIFA_PLAYERS_PER_TEAM,
            },
            {
              header: headers.away,
              color: COLORS.away,
              labels: players('away'),
              perRow: FIFA_PLAYERS_PER_TEAM,
            },
          ]
  const codes = placeBlocks(codeBlocks, {
    top: MARGIN,
    bottom: 100 - MARGIN,
    columns: 1,
    headerShare: 0.12,
    maxRowHeight: 8,
    idPrefix: `fifa-${kind}-code`,
  })
  const groups = qualifierGroups(ofKind, kind === 'player')
  const twoColumns = groups.length > 6
  const qualifiers = groups.length
    ? placeBlocks(
        groups.map((group, index) => ({
          header: group.group ?? headers.ungrouped,
          color: QUALIFIER_COLORS[index % QUALIFIER_COLORS.length] as string,
          labels: group.values,
          qualifierGroup: group.group,
          perRow: twoColumns ? 4 : 8,
        })),
        {
          top: codes.bottom + 3 * GAP,
          bottom: 100 - MARGIN,
          columns: twoColumns ? 2 : 1,
          headerShare: twoColumns ? 0.28 : 0.16,
          maxRowHeight: 6,
          idPrefix: `fifa-${kind}-qualifier`,
        }
      ).buttons
    : []
  return {
    version: `${VERSION_PREFIX}${kind}`,
    buttons: [...codes.buttons, ...qualifiers],
  }
}
