import type { Annotation, FifaRowKind } from '@/lib/bindings'
import { fifaKindOf } from '@/features/annotation/utils/fifaRows'
import { matchesQualifierFilter, type QualifierChoice } from './qualifierFilter'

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
  source: FifaRowKind | null
  path: CodePath
}

/** What narrows the Timeline's annotations; all parts must pass. */
export interface TimelineFilter {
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
 * Whether an annotation passes the filter: any of the chosen codes, the
 * qualifier choices, and each of the other conditions.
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

/**
 * The filter as it applies while the Timeline shows one FIFA kind: codes of
 * the other kinds, whose rows are not there, do not narrow anything.
 */
export function filterForKind(
  filter: TimelineFilter,
  kind: FifaRowKind | null
): TimelineFilter {
  const codes = filter.codes.filter(
    ({ source }) => source === null || source === kind
  )
  return codes.length === filter.codes.length ? filter : { ...filter, codes }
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
  const filter: TimelineFilter = {
    codes: list(stored.codes).filter(
      ({ source, path }) =>
        [null, 'phase', 'event', 'player'].includes(source as string | null) &&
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
