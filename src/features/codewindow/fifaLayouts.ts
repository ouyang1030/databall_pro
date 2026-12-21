import type {
  Annotation,
  CodeButton,
  CodeWindowLayout,
  FifaRowKind,
  ProviderAnalysisData,
  TeamSide,
  TrackedGoalkeepers,
  TrackedPlayer,
} from '@/lib/bindings'
import {
  FIFA_IN_POSSESSION,
  FIFA_OUT_OF_POSSESSION,
  FIFA_PHASES_IN_POSSESSION,
  FIFA_PHASES_OUT_OF_POSSESSION,
  fifaKindOf,
} from '@/features/annotation/utils/fifaRows'
import { TEAM_COLORS } from '@/features/annotation/utils/annotationTeam'
import {
  FIFA_EVENT_TYPES,
  FIFA_GOALKEEPER_GROUPS,
  FIFA_PLAYER_GROUPS,
  FIFA_QUALIFIERS,
  type QualifierGroupValues,
} from './fifaBuiltins'

/** A FIFA template's `version`: this prefix and its kind. */
const VERSION_PREFIX = 'fifa-'
/** Player buttons per team: `home1` … `home12`, `away1` … `away12`. */
export const FIFA_PLAYERS_PER_TEAM = 12
/** A row of the match's players. */
const PLAYERS_PER_ROW = 8
const SIDES: TeamSide[] = ['home', 'away']

const MARGIN = 1.5
const GAP = 0.6
const HEADER_COLOR = '#64748B'
const COLORS = {
  inPossession: '#10B981',
  outOfPossession: '#F43F5E',
  event: '#6366F1',
  team: '#607D8B',
  ...TEAM_COLORS,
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

/** Whether a layout is a generated FIFA template. */
export function isFifaLayout(layout: CodeWindowLayout | null): boolean {
  return layout?.version.startsWith(VERSION_PREFIX) ?? false
}

/** Localized section and row headers. */
export interface FifaTemplateHeaders {
  events: string
  /** The team buttons' header. */
  team: string
  home: string
  away: string
  ungrouped: string
}

const byName = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true })

/** A team of the match and its players who appeared, by shirt number. */
export interface FifaTeamPlayers {
  team: string
  players: { jersey: number | null; name: string; goalkeeper?: boolean }[]
}

/** The match's players who appeared, by side. */
export type FifaMatchPlayers = Record<TeamSide, FifaTeamPlayers>

/**
 * The active dataset's players who appeared, those with tracking samples, by
 * side and shirt number under their team's name, with the goalkeepers the
 * dataset names; null without any.
 */
export function fifaMatchPlayers(
  analysis: ProviderAnalysisData | null,
  tracked: TrackedPlayer[],
  goalkeepers: TrackedGoalkeepers | null = null
): FifaMatchPlayers | null {
  if (!analysis) return null
  const appeared = new Set(tracked.map(player => player.playerId))
  const keepers = [goalkeepers?.homePlayerId, goalkeepers?.awayPlayerId]
  const last = Number.MAX_SAFE_INTEGER
  const team = (side: TeamSide): FifaTeamPlayers => ({
    team:
      analysis.teams
        .find(team => team.side.toLowerCase() === side)
        ?.name?.trim() || (side === 'home' ? 'Home' : 'Away'),
    players: analysis.players
      .filter(
        player =>
          player.side.toLowerCase() === side && appeared.has(player.playerId)
      )
      .map(player => ({
        jersey: player.jersey,
        name: player.name?.trim() || player.playerId,
        goalkeeper: keepers.includes(player.playerId),
      }))
      .sort((a, b) => (a.jersey ?? last) - (b.jersey ?? last)),
  })
  const players = { home: team('home'), away: team('away') }
  return players.home.players.length + players.away.players.length > 0
    ? players
    : null
}

const playerLabel = ({ jersey, name }: FifaTeamPlayers['players'][number]) =>
  jersey === null ? name : `${jersey} ${name}`

/** A name without case or accents: FIFA's spelling differs from the roster's. */
const fold = (text: string) =>
  text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

/**
 * Qualifier groups and values, by name. `openingOnly` keeps the groups that
 * open an annotation's qualifiers: the labels', since the import writes each
 * label before its attributes.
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
    .sort(groupOrder)
}

interface Block {
  header: string
  color: string
  /** A null keeps its place empty, so a row can end early. */
  labels: (string | null)[]
  /** Code buttons file their label under it as subcategory. */
  category?: string
  /** Code buttons record this team. */
  team?: TeamSide
  /** Team buttons instead, each setting the side at its place. */
  teamButtons?: TeamSide[]
  /** Qualifier buttons of this group; absent for code buttons. */
  qualifierGroup?: string | null
  /** The codes its qualifier buttons show for; absent shows them always. */
  linkedCodes?: string[]
  perRow: number
}

const rounded = (value: number) => Math.round(value * 100) / 100

/** A template button with rounded geometry. */
function templateButton(
  id: string,
  fields: Pick<CodeButton, 'label' | 'color' | 'x' | 'y' | 'width' | 'height'>,
  kind: Pick<CodeButton, 'category' | 'subcategory' | 'buttonType'> &
    Partial<Pick<CodeButton, 'qualifierGroup' | 'linkedCodes' | 'team'>>
): CodeButton {
  return {
    id,
    ...fields,
    x: rounded(fields.x),
    y: rounded(fields.y),
    width: rounded(fields.width),
    height: rounded(fields.height),
    parentId: null,
    shortcut: null,
    zIndex: 0,
    ...kind,
  }
}

const groupOrder = (a: QualifierGroupValues, b: QualifierGroupValues) =>
  a.group === null ? 1 : b.group === null ? -1 : byName(a.group, b.group)

/** Each phase's qualifier groups: a group goes with the phase it occurs on most. */
function phaseQualifierGroups(
  phaseAnnotations: Annotation[]
): Map<string, QualifierGroupValues[]> {
  const occurrences = new Map<string | null, Map<string, number>>()
  const values = new Map<string | null, Set<string>>()
  for (const annotation of phaseAnnotations) {
    const phase = (annotation.subcategory ?? annotation.category).toUpperCase()
    for (const { group, text } of annotation.qualifiers) {
      const byPhase = occurrences.get(group) ?? new Map<string, number>()
      byPhase.set(phase, (byPhase.get(phase) ?? 0) + 1)
      occurrences.set(group, byPhase)
      const seen = values.get(group) ?? new Set<string>()
      seen.add(text)
      values.set(group, seen)
    }
  }
  const groupsOf = new Map<string, QualifierGroupValues[]>()
  for (const [group, byPhase] of occurrences) {
    const [phase] = [...byPhase].sort(
      (a, b) => b[1] - a[1] || byName(a[0], b[0])
    )[0] as [string, number]
    const groups = groupsOf.get(phase) ?? []
    groups.push({ group, values: [...(values.get(group) ?? [])].sort(byName) })
    groupsOf.set(phase, groups.sort(groupOrder))
  }
  return groupsOf
}

/** FIFA's groups, in the order the annotations' groups take. */
const ordered = (groups: QualifierGroupValues[]) =>
  groups
    .map(({ group, values }) => ({ group, values: [...values].sort(byName) }))
    .sort(groupOrder)

/**
 * Phases in two columns, In and Out of Possession, each beside its qualifier
 * groups, then the team buttons. Tags are filed as the import files phases:
 * possession, then the phase.
 */
function phaseLayoutButtons(
  groupsOf: Map<string, QualifierGroupValues[]>,
  headers: FifaTemplateHeaders
): CodeButton[] {
  const perRow = 5
  const headerHeight = 5
  // The team buttons' row, below the phases.
  const teamHeight = 6
  const phaseGap = 1.2
  const columnWidth = (100 - 2 * MARGIN - 2 * GAP) / 2
  const phaseWidth = columnWidth * 0.3
  const groupWidth = columnWidth * 0.22
  const valueWidth =
    (columnWidth - phaseWidth - groupWidth - 2 * GAP - (perRow - 1) * GAP) /
    perRow
  const groupRows = (group: QualifierGroupValues) =>
    Math.max(1, Math.ceil(group.values.length / perRow))
  const rowsOf = (phase: string) =>
    Math.max(
      1,
      (groupsOf.get(phase) ?? []).reduce(
        (sum, group) => sum + groupRows(group),
        0
      )
    )
  const columns = [
    {
      category: FIFA_IN_POSSESSION,
      phases: FIFA_PHASES_IN_POSSESSION,
      color: COLORS.inPossession,
    },
    {
      category: FIFA_OUT_OF_POSSESSION,
      phases: FIFA_PHASES_OUT_OF_POSSESSION,
      color: COLORS.outOfPossession,
    },
  ]
  const top = MARGIN + headerHeight + GAP
  const maxRows = Math.max(
    ...columns.map(column =>
      column.phases.reduce((sum, phase) => sum + rowsOf(phase), 0)
    )
  )
  const gaps =
    (maxRows - 1) * GAP +
    (FIFA_PHASES_IN_POSSESSION.length - 1) * phaseGap +
    phaseGap +
    teamHeight
  const rowHeight = Math.min(8, (100 - MARGIN - top - gaps) / maxRows)
  const buttons: CodeButton[] = []
  const add = (
    fields: Parameters<typeof templateButton>[1],
    kind: Parameters<typeof templateButton>[2]
  ) =>
    buttons.push(
      templateButton(`fifa-phase-${buttons.length + 1}`, fields, kind)
    )
  let colorIndex = 0
  let end = top
  columns.forEach((column, columnIndex) => {
    const x = MARGIN + columnIndex * (columnWidth + 2 * GAP)
    add(
      {
        label: column.category,
        color: HEADER_COLOR,
        x,
        y: MARGIN,
        width: columnWidth,
        height: headerHeight,
      },
      { category: '', subcategory: null, buttonType: 'text' }
    )
    let y = top
    for (const phase of column.phases) {
      const rows = rowsOf(phase)
      add(
        {
          label: phase,
          color: column.color,
          x,
          y,
          width: phaseWidth,
          height: rows * rowHeight + (rows - 1) * GAP,
        },
        { category: column.category, subcategory: phase, buttonType: 'tag' }
      )
      let rowY = y
      for (const group of groupsOf.get(phase) ?? []) {
        const span = groupRows(group)
        const groupX = x + phaseWidth + GAP
        add(
          {
            label: group.group ?? headers.ungrouped,
            color: HEADER_COLOR,
            x: groupX,
            y: rowY,
            width: groupWidth,
            height: span * rowHeight + (span - 1) * GAP,
          },
          { category: '', subcategory: null, buttonType: 'text' }
        )
        const color = QUALIFIER_COLORS[
          colorIndex++ % QUALIFIER_COLORS.length
        ] as string
        group.values.forEach((value, index) => {
          add(
            {
              label: value,
              color,
              x:
                groupX +
                groupWidth +
                GAP +
                (index % perRow) * (valueWidth + GAP),
              y: rowY + Math.floor(index / perRow) * (rowHeight + GAP),
              width: valueWidth,
              height: rowHeight,
            },
            {
              category: '',
              subcategory: null,
              buttonType: 'qualifier',
              qualifierGroup: group.group,
            }
          )
        })
        rowY += span * (rowHeight + GAP)
      }
      y += rows * (rowHeight + GAP) + phaseGap
    }
    end = Math.max(end, y)
  })
  add(
    {
      label: headers.team,
      color: HEADER_COLOR,
      x: MARGIN,
      y: end,
      width: phaseWidth,
      height: teamHeight,
    },
    { category: '', subcategory: null, buttonType: 'text' }
  )
  SIDES.forEach((side, index) =>
    add(
      {
        label: headers[side],
        color: COLORS.team,
        x: MARGIN + (index + 1) * (phaseWidth + GAP),
        y: end,
        width: phaseWidth,
        height: teamHeight,
      },
      { category: '', subcategory: null, buttonType: 'team', team: side }
    )
  )
  return buttons
}

const rowsOf = (block: Block) =>
  Math.max(1, Math.ceil(block.labels.length / block.perRow))

/** `blocks` in `count` balanced contiguous columns, keeping the reading order. */
function balancedColumns(blocks: Block[], count: number): Block[][] {
  const totalRows = blocks.reduce((sum, block) => sum + rowsOf(block), 0)
  const columns: Block[][] = [[]]
  let rowsSoFar = 0
  for (const block of blocks) {
    const column = columns[columns.length - 1] as Block[]
    if (
      column.length > 0 &&
      columns.length < count &&
      rowsSoFar >= (totalRows * columns.length) / count
    )
      columns.push([block])
    else column.push(block)
    rowsSoFar += rowsOf(block)
  }
  return columns
}

/** The rows the longest of `blocks`' columns takes. */
const rowsIn = (blocks: Block[], count: number) =>
  Math.max(
    ...balancedColumns(blocks, count).map(column =>
      column.reduce((sum, block) => sum + rowsOf(block), 0)
    )
  )

/**
 * Lays out `blocks` (a header beside rows of buttons) in `columns` columns
 * between `top` and `bottom`; returns the buttons and where they end.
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
  const columns = balancedColumns(blocks, options.columns)
  const maxRows = rowsIn(blocks, options.columns)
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
    fields: Parameters<typeof templateButton>[1],
    kind: Pick<CodeButton, 'category' | 'buttonType'> &
      Partial<Pick<CodeButton, 'qualifierGroup' | 'linkedCodes' | 'team'>> & {
        subcategory?: string
      }
  ) =>
    buttons.push(
      templateButton(`${options.idPrefix}-${buttons.length + 1}`, fields, {
        subcategory: null,
        ...kind,
      })
    )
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
        // A group's header shows with its buttons.
        {
          category: '',
          buttonType: 'text',
          ...(block.linkedCodes && { linkedCodes: block.linkedCodes }),
        }
      )
      const itemsX = x + headerWidth + GAP
      const itemWidth =
        (columnWidth - headerWidth - GAP - (block.perRow - 1) * GAP) /
        block.perRow
      block.labels.forEach((label, index) => {
        if (label === null) return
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
          block.teamButtons
            ? {
                category: '',
                buttonType: 'team',
                team: block.teamButtons[index],
              }
            : block.qualifierGroup !== undefined
              ? {
                  category: '',
                  buttonType: 'qualifier',
                  qualifierGroup: block.qualifierGroup,
                  ...(block.linkedCodes && { linkedCodes: block.linkedCodes }),
                }
              : {
                  ...(block.category === undefined
                    ? { category: label }
                    : { category: block.category, subcategory: label }),
                  buttonType: 'tag',
                  ...(block.team && { team: block.team }),
                }
        )
      })
      y += rows * (rowHeight + GAP)
    }
    end = Math.max(end, y - GAP)
  })
  return { buttons, bottom: end }
}

/** Where a template's qualifier buttons go, as percentages of the canvas. */
interface Area {
  top: number
  bottom: number
}

/** Each team's players in rows of eight, home first, each team on new rows. */
function playerRows(
  players: FifaMatchPlayers,
  name: (player: FifaTeamPlayers['players'][number]) => string
): (string | null)[] {
  const [home = [], away = []] = SIDES.map(side =>
    players[side].players.map(name)
  )
  const padding =
    (PLAYERS_PER_ROW - (home.length % PLAYERS_PER_ROW)) % PLAYERS_PER_ROW
  return [...home, ...Array<null>(padding).fill(null), ...away]
}

/**
 * Each event type's qualifier groups, linked to it, and laid out in one area
 * all event types share: only the target's are shown. The import files an
 * event under its type, as the type's button does. The groups naming a
 * player hold the match's players, as FIFA spells a name it holds.
 */
function eventQualifierButtons(
  eventTypes: string[],
  ofKind: Annotation[],
  headers: FifaTemplateHeaders,
  players: FifaMatchPlayers | null,
  area: Area
): CodeButton[] {
  return eventTypes.flatMap((type, eventIndex) => {
    const rows = ofKind.filter(a => a.category === type)
    const groups =
      ofKind.length > 0
        ? qualifierGroups(rows, false)
        : ordered(FIFA_QUALIFIERS.event[type] ?? [])
    const linkedCodes = [type]
    const blocks = groups.flatMap((group, index): Block[] => {
      const block = {
        header: group.group ?? headers.ungrouped,
        color: QUALIFIER_COLORS[index % QUALIFIER_COLORS.length] as string,
        qualifierGroup: group.group,
        linkedCodes,
        perRow: PLAYERS_PER_ROW,
      }
      if (players && FIFA_PLAYER_GROUPS.includes(group.group ?? '')) {
        // As FIFA spells a name it holds, so its annotations light them.
        const spelled = new Map(group.values.map(name => [fold(name), name]))
        return [
          {
            ...block,
            labels: playerRows(
              players,
              ({ name }) => spelled.get(fold(name)) ?? name
            ),
          },
        ]
      }
      return group.values.length > 0 ? [{ ...block, labels: group.values }] : []
    })
    return blocks.length > 0
      ? placeBlocks(blocks, {
          ...area,
          columns: 1,
          headerShare: 0.16,
          maxRowHeight: 6,
          idPrefix: `fifa-event-${eventIndex + 1}-qualifier`,
        }).buttons
      : []
  })
}

/**
 * The players' label groups. With the goalkeepers known, their groups are
 * linked to them and laid out below the others, which always show.
 */
function playerQualifierButtons(
  ofKind: Annotation[],
  headers: FifaTemplateHeaders,
  players: FifaMatchPlayers | null,
  area: Area
): CodeButton[] {
  const groups =
    ofKind.length > 0
      ? qualifierGroups(ofKind, true)
      : ordered(FIFA_QUALIFIERS.player)
  // The import files a matched player as the player's button does: the
  // keeper's label is the subcategory of the keeper's annotations too.
  const linkedCodes = players
    ? SIDES.flatMap(side => players[side].players)
        .filter(player => player.goalkeeper)
        .map(playerLabel)
    : []
  const twoColumns = groups.length > 6
  const block = (group: QualifierGroupValues, index: number): Block => ({
    header: group.group ?? headers.ungrouped,
    color: QUALIFIER_COLORS[index % QUALIFIER_COLORS.length] as string,
    labels: group.values,
    qualifierGroup: group.group,
    perRow: twoColumns ? 4 : 8,
  })
  const blocks = groups.map(block)
  const linked = linkedCodes.length > 0
  const always = blocks.filter(
    b => !linked || !FIFA_GOALKEEPER_GROUPS.includes(b.qualifierGroup ?? '')
  )
  const keeper = blocks
    .filter(b => !always.includes(b))
    .map(b => ({ ...b, linkedCodes }))
  const columns = twoColumns ? 2 : 1
  const options = (top: number, bottom: number, part: string) => ({
    top,
    bottom,
    columns,
    headerShare: twoColumns ? 0.28 : 0.16,
    maxRowHeight: 6,
    idPrefix: `fifa-player-${part}`,
  })
  if (keeper.length === 0)
    return always.length > 0
      ? placeBlocks(always, options(area.top, area.bottom, 'qualifier')).buttons
      : []
  // The keepers' groups take the rows they need below the others.
  const share =
    rowsIn(always, columns) /
    (rowsIn(always, columns) + rowsIn(keeper, columns))
  const split = area.top + (area.bottom - area.top - 3 * GAP) * share
  return [
    ...placeBlocks(always, options(area.top, split, 'qualifier')).buttons,
    ...placeBlocks(keeper, options(split + 3 * GAP, area.bottom, 'keeper'))
      .buttons,
  ]
}

/**
 * A FIFA template for one kind of row, from the project's FIFA annotations:
 * phases by possession, event types (FIFA's, and any other the annotations
 * hold), or players, with their qualifier buttons (players: label groups only).
 * Without annotations of the kind, the qualifiers are FIFA's
 * (`FIFA_QUALIFIERS`). With the match's `players`, the players are they, each
 * filed under the team, and the event groups naming a player hold them;
 * without them, players are `home1`…`away12`. A player's button records the
 * player's team; the phase and event templates have a Home and an Away team
 * button. Event qualifiers show for their event type, the keepers' for the
 * keepers.
 */
export function buildFifaLayout(
  kind: FifaRowKind,
  annotations: Annotation[],
  headers: FifaTemplateHeaders,
  players: FifaMatchPlayers | null = null
): CodeWindowLayout {
  const ofKind = annotations.filter(a => fifaKindOf(a) === kind)
  if (kind === 'phase')
    return {
      version: `${VERSION_PREFIX}${kind}`,
      buttons: phaseLayoutButtons(
        ofKind.length > 0
          ? phaseQualifierGroups(ofKind)
          : new Map(
              Object.entries(FIFA_QUALIFIERS.phase).map(([phase, groups]) => [
                phase,
                ordered(groups),
              ])
            ),
        headers
      ),
    }
  const slots = (side: TeamSide) =>
    Array.from({ length: FIFA_PLAYERS_PER_TEAM }, (_, n) => `${side}${n + 1}`)
  const eventTypes = [
    ...new Set([...FIFA_EVENT_TYPES, ...ofKind.map(a => a.category)]),
  ].sort(byName)
  const codeBlocks: Block[] =
    kind === 'event'
      ? [
          {
            header: headers.events,
            color: COLORS.event,
            labels: eventTypes,
            perRow: 7,
          },
          {
            header: headers.team,
            color: COLORS.team,
            labels: SIDES.map(side => headers[side]),
            teamButtons: SIDES,
            perRow: 7,
          },
        ]
      : SIDES.map(side =>
          players
            ? {
                header: players[side].team,
                color: COLORS[side],
                labels: players[side].players.map(playerLabel),
                category: players[side].team,
                team: side,
                perRow: PLAYERS_PER_ROW,
              }
            : {
                header: headers[side],
                color: COLORS[side],
                labels: slots(side),
                team: side,
                perRow: FIFA_PLAYERS_PER_TEAM,
              }
        )
  const codes = placeBlocks(codeBlocks, {
    top: MARGIN,
    bottom: 100 - MARGIN,
    columns: 1,
    headerShare: 0.12,
    maxRowHeight: 8,
    idPrefix: `fifa-${kind}-code`,
  })
  const area = { top: codes.bottom + 3 * GAP, bottom: 100 - MARGIN }
  const qualifiers =
    kind === 'event'
      ? eventQualifierButtons(eventTypes, ofKind, headers, players, area)
      : playerQualifierButtons(ofKind, headers, players, area)
  return {
    version: `${VERSION_PREFIX}${kind}`,
    buttons: [...codes.buttons, ...qualifiers],
  }
}
