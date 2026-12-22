import { scopes, type TimeScope } from './matchTime'
import type { Annotation, FifaRowKind, TeamSide } from '@/lib/bindings'
import { fifaKindOf } from '@/features/annotation/utils/fifaRows'
import { matchesQualifierFilter, type QualifierChoice } from './qualifierFilter'

/** Where an annotation comes from: FIFA's kind, null for all the others. */
export type TimelineSource = FifaRowKind | null

/** The kinds of FIFA annotation, in the order the Timeline shows them. */
export const FIFA_ROW_KINDS: FifaRowKind[] = ['phase', 'event', 'player']

/**
 * A place in the code hierarchy, from the top: a category, its subcategory
 * (null for a label filed right under the category), a label. A shorter path
 * stands for everything below it.
 */
export type CodePath = (string | null)[]

/**
 * A chosen code. `source` is the FIFA kind it belongs to, null for the other
 * annotations: FIFA's `In Possession` is not the user's.
 */
export interface CodeChoice {
  source: TimelineSource
  path: CodePath
}

/** What narrows the Timeline's annotations; all parts must pass. */
export interface TimelineFilter {
  /** Left out: the user's annotations and FIFA's first kind (phases). */
  sources?: TimelineSource[]
  /** Left out: both teams. Annotations without a team always pass. */
  team?: TeamSide
  time?: TimeScope
  codes: CodeChoice[]
  qualifiers: QualifierChoice[]
  /** Only annotations with notes. */
  hasNotes: boolean
  /** Only annotations without an end frame. */
  openEnded: boolean
}

export const NO_FILTER: TimelineFilter = {
  codes: [],
  qualifiers: [],
  hasNotes: false,
  openEnded: false,
}

/** How many choices narrow the annotations. */
export function filterCount(filter: TimelineFilter): number {
  return (
    filter.codes.length +
    filter.qualifiers.length +
    Number(!!filter.sources) +
    Number(!!filter.team) +
    Number(!!filter.time && filter.time !== 'all') +
    Number(filter.hasNotes) +
    Number(filter.openEnded)
  )
}

function codeOf(annotation: Annotation): CodeChoice {
  return {
    source: fifaKindOf(annotation),
    path: [
      annotation.category.trim(),
      annotation.subcategory?.trim() || null,
      annotation.label.trim(),
    ],
  }
}

/** Whether `outer` is `inner` or stands above it. */
function covers(outer: CodeChoice, inner: CodeChoice): boolean {
  return (
    outer.source === inner.source &&
    outer.path.length <= inner.path.length &&
    outer.path.every((name, level) => name === inner.path[level])
  )
}

/**
 * Whether an annotation passes the parts of the filter about its tag: any of
 * the chosen codes, the qualifier choices, and each of the other conditions.
 * Sources and team are `isOffered`, the time needs the clock.
 */
export function matchesTimelineFilter(
  annotation: Annotation,
  filter: TimelineFilter
): boolean {
  if (filter.hasNotes && !annotation.notes?.trim()) return false
  if (filter.openEnded && annotation.endFrame !== null) return false
  if (filter.codes.length > 0) {
    const code = codeOf(annotation)
    if (!filter.codes.some(choice => covers(choice, code))) return false
  }
  return matchesQualifierFilter(annotation, filter.qualifiers)
}

/** The FIFA kinds among `annotations`, in the Timeline's order. */
export function fifaKindsOf(annotations: Annotation[]): FifaRowKind[] {
  const kinds = new Set(annotations.map(fifaKindOf))
  return FIFA_ROW_KINDS.filter(kind => kinds.has(kind))
}

/**
 * The sources shown until others are chosen, of a project holding `kinds`:
 * the user's annotations and one FIFA kind, phases if there are any.
 */
export function defaultSources(kinds: FifaRowKind[]): TimelineSource[] {
  return [null, ...kinds.slice(0, 1)]
}

/** `sources` in order, or undefined when they are those shown by default. */
export function chosenSources(
  sources: TimelineSource[],
  kinds: FifaRowKind[]
): TimelineSource[] | undefined {
  const chosen = [null, ...kinds].filter(source => sources.includes(source))
  const usual = defaultSources(kinds)
  return chosen.length === usual.length &&
    chosen.every((source, i) => source === usual[i])
    ? undefined
    : chosen
}

/**
 * The filter as it applies to a project holding the FIFA `kinds`: a choice of
 * sources it no longer has falls back to the default, a team or a time it
 * cannot tell apart is left out, and so are the codes of the sources hidden.
 */
export function resolveFilter(
  stored: TimelineFilter,
  has: { kinds: FifaRowKind[]; teams: boolean; times: boolean }
): { filter: TimelineFilter; sources: TimelineSource[] } {
  const chosen =
    stored.sources?.length &&
    stored.sources.every(source => !source || has.kinds.includes(source))
      ? chosenSources(stored.sources, has.kinds)
      : undefined
  const sources = chosen ?? defaultSources(has.kinds)
  const codes = stored.codes.filter(({ source }) => sources.includes(source))
  const filter: TimelineFilter = {
    // Removing every chosen code would silently turn an empty result into all rows.
    codes: codes.length > 0 ? codes : stored.codes,
    qualifiers: stored.qualifiers,
    hasNotes: stored.hasNotes,
    openEnded: stored.openEnded,
  }
  if (chosen) filter.sources = chosen
  if (has.teams && stored.team) filter.team = stored.team
  if (has.times && stored.time && stored.time !== 'all')
    filter.time = stored.time
  return { filter, sources }
}

/** Whether an annotation is of one of the sources, and of the team if any. */
export function isOffered(
  annotation: Annotation,
  sources: TimelineSource[],
  team: TeamSide | undefined
): boolean {
  return (
    sources.includes(fifaKindOf(annotation)) &&
    (!team || annotation.team === null || annotation.team === team)
  )
}

export interface CodeNode extends CodeChoice {
  children: CodeNode[]
}

/** The name a node adds to its parent's. */
export function nodeName(path: CodePath): string {
  return path.at(-1) ?? ''
}

/**
 * The codes of `annotations` as trees, the user's before FIFA's, with the
 * chosen ones, so that a choice no annotation carries any more can still be
 * undone. A level that only repeats the one above it, or is empty, is left out.
 */
export function codeOptions(
  annotations: Annotation[],
  choices: CodeChoice[]
): CodeNode[] {
  const roots: CodeNode[] = []
  const add = ({ source, path }: CodeChoice) => {
    let siblings = roots
    path.forEach((name, level) => {
      if (name === null) return
      const own = { source, path: path.slice(0, level + 1) }
      let node = siblings.find(
        other => other.path.length === own.path.length && covers(other, own)
      )
      if (!node) {
        node = { ...own, children: [] }
        siblings.push(node)
      }
      siblings = node.children
    })
  }
  const seen = new Set<string>()
  for (const annotation of annotations) {
    const code = codeOf(annotation)
    const key = JSON.stringify([code.source, code.path])
    if (seen.has(key)) continue
    seen.add(key)
    add(code)
  }
  choices.forEach(add)

  const tidy = (nodes: CodeNode[]): CodeNode[] =>
    nodes
      .map(node => {
        const children = tidy(node.children)
        const only = children.length === 1 ? children[0] : undefined
        const redundant =
          only &&
          only.children.length === 0 &&
          ['', nodeName(node.path)].includes(nodeName(only.path)) &&
          !choices.some(choice => covers(only, choice))
        return { ...node, children: redundant ? [] : children }
      })
      .sort((a, b) =>
        nodeName(a.path).localeCompare(nodeName(b.path), undefined, {
          numeric: true,
        })
      )
  const tree = tidy(roots)
  return [
    ...tree.filter(node => node.source === null),
    ...tree.filter(node => node.source !== null),
  ]
}

/** Whether a node is chosen: itself, through a parent, or child by child. */
export function codeState(
  node: CodeNode,
  choices: CodeChoice[]
): 'on' | 'off' | 'partial' {
  if (choices.some(choice => covers(choice, node))) return 'on'
  if (
    node.children.length > 0 &&
    node.children.every(child => codeState(child, choices) === 'on')
  )
    return 'on'
  return choices.some(choice => covers(node, choice)) ? 'partial' : 'off'
}

/**
 * `choices` with `node` added, or removed when it is on. Removing one below a
 * chosen parent keeps the parent's other children.
 */
export function toggledCode(
  choices: CodeChoice[],
  node: CodeNode,
  options: CodeNode[]
): CodeChoice[] {
  const outside = choices.filter(choice => !covers(node, choice))
  if (codeState(node, choices) !== 'on')
    return [...outside, { source: node.source, path: node.path }]
  const kept = outside.filter(choice => !covers(choice, node))
  if (kept.length === outside.length) return kept
  const others = (nodes: CodeNode[], chosen: boolean): CodeChoice[] =>
    nodes.flatMap(other => {
      if (covers(other, node)) {
        const below = chosen || outside.some(choice => covers(choice, other))
        return other.path.length === node.path.length
          ? []
          : others(other.children, below)
      }
      return chosen ? [{ source: other.source, path: other.path }] : []
    })
  return [...kept, ...others(options, false)]
}

/** A stored filter, without the parts that are malformed. */
export function storedTimelineFilter(value: unknown): TimelineFilter | null {
  if (typeof value !== 'object' || value === null) return null
  const stored = value as Partial<Record<keyof TimelineFilter, unknown>>
  const isName = (name: unknown) => name === null || typeof name === 'string'
  const list = (items: unknown): Record<string, unknown>[] =>
    Array.isArray(items)
      ? items.filter(item => typeof item === 'object' && item !== null)
      : []
  const sources = Array.isArray(stored.sources)
    ? stored.sources.filter(source =>
        [null, ...FIFA_ROW_KINDS].includes(source as TimelineSource)
      )
    : []
  const filter: TimelineFilter = {
    ...(sources.length > 0 ? { sources: sources as TimelineSource[] } : {}),
    ...(stored.team === 'home' || stored.team === 'away'
      ? { team: stored.team }
      : {}),
    ...(scopes.includes(stored.time as TimeScope)
      ? { time: stored.time as TimeScope }
      : {}),
    codes: list(stored.codes).filter(
      ({ source, path }) =>
        [null, ...FIFA_ROW_KINDS].includes(source as TimelineSource) &&
        Array.isArray(path) &&
        path.length > 0 &&
        path.length <= 3 &&
        path.every(isName)
    ) as unknown as CodeChoice[],
    qualifiers: list(stored.qualifiers).filter(
      ({ group, text }) => isName(group) && isName(text)
    ) as unknown as QualifierChoice[],
    hasNotes: stored.hasNotes === true,
    openEnded: stored.openEnded === true,
  }
  return filterCount(filter) > 0 ? filter : null
}
