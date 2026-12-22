import type { StatRow } from './statSources'

export interface Moment {
  start: number
  startFrame?: number
  end: number
  caption: string
  /** When it was, where that is not the video's own time. */
  clock?: string
  /** What the list says at the end of its line. */
  tag?: { text: string; color?: string }
  fromPoint?: boolean
  toPoint?: boolean
  /** The preview around a point stays inside these, its period's ends. */
  bounds?: [number, number]
}

export const MINUS = '−'

/** A signed number, with a real minus. */
export function signed(value: number, digits: number): string {
  const text = Math.abs(value).toFixed(digits)
  return Number(text) === 0 ? text : (value < 0 ? MINUS : '+') + text
}

/** Seconds as `12:03`. */
export function clockLabel(seconds: number): string {
  const whole = Math.floor(Math.abs(seconds))
  return (
    (seconds < 0 ? MINUS : '') +
    Math.floor(whole / 60) +
    ':' +
    String(whole % 60).padStart(2, '0')
  )
}

/** Seconds to a tenth, `12:03.4`. */
export function tenthsLabel(seconds: number): string {
  const tenths = Math.round(Math.abs(seconds) * 10)
  return (
    (seconds < 0 && tenths ? MINUS : '') +
    `${clockLabel(Math.floor(tenths / 10))}.${tenths % 10}`
  )
}

export interface SunburstNode {
  name: string
  value: number
  children?: SunburstNode[]
  moments?: Moment[]
}

export function buildSunburstData(
  rows: StatRow[],
  levels: string[],
  metric: 'frequency' | 'duration',
  missing: string
): SunburstNode {
  const root: SunburstNode = { name: '', value: 0, children: [] }
  const paths = new Map<string, SunburstNode>()
  for (const row of rows) {
    const value = metric === 'frequency' ? 1 : row.end - row.start
    if (value <= 0) continue
    root.value += value
    let parent = root
    const path: string[] = []
    for (const level of levels) {
      const name = row.fields[level] || missing
      path.push(name)
      const key = JSON.stringify(path)
      let node = paths.get(key)
      if (!node) {
        node = { name, value: 0, moments: [] }
        paths.set(key, node)
        parent.children ??= []
        parent.children.push(node)
      }
      node.value += value
      node.moments?.push(row)
      parent = node
    }
  }
  return root
}

export interface Flow {
  from: string
  to: string
  moments: Moment[]
  share: number
}
export interface SankeyData {
  nodes: { name: string }[]
  links: { source: number; target: number; value: number }[]
}

/** Separate streams prevent an opponent's simultaneous action or a new half
 * from becoming the next action. Repeated and overlapping clips are distinct. */
export function transitions(
  rows: StatRow[],
  level: string,
  maxGap: number,
  merge: boolean
): Flow[] {
  const last = new Map<string, Moment & { name: string }>()
  const pairs = new Map<string, Flow>()
  const totals = new Map<string, number>()
  for (const row of rows) {
    const stream = JSON.stringify([row.team, row.period, row.fields.coder])
    const name = row.fields[level]
    const prev = last.get(stream)
    if (!name) {
      last.delete(stream)
      continue
    }
    const current = {
      name,
      start: row.start,
      startFrame: row.startFrame,
      end: row.end,
      caption: row.caption,
    }
    last.set(stream, current)
    if (!prev || row.start - prev.end > maxGap) continue
    if (merge && prev.name === name) {
      current.end = Math.max(row.end, prev.end)
      continue
    }
    if (row.start < prev.end || row.start === prev.start) continue
    const key = JSON.stringify([prev.name, name])
    const flow = pairs.get(key) ?? {
      from: prev.name,
      to: name,
      share: 0,
      moments: [] as Moment[],
    }
    flow.moments.push({
      start: prev.start,
      startFrame: prev.startFrame,
      end: row.end,
      fromPoint: prev.start === prev.end,
      toPoint: row.start === row.end,
      caption: prev.caption + ' → ' + row.caption,
    })
    pairs.set(key, flow)
    totals.set(prev.name, (totals.get(prev.name) ?? 0) + 1)
  }
  const flows = [...pairs.values()]
  for (const flow of flows)
    flow.share = flow.moments.length / (totals.get(flow.from) ?? 1)
  return flows.sort((a, b) => b.moments.length - a.moments.length)
}

/** Recharts needs separate left/right nodes even for a self transition. */
export function buildSankeyData(flows: Flow[]): SankeyData {
  const nodes: { name: string }[] = []
  const ids = new Map<string, number>()
  const id = (name: string) => {
    const existing = ids.get(name)
    if (existing !== undefined) return existing
    const index = nodes.length
    nodes.push({ name })
    ids.set(name, index)
    return index
  }
  const links = flows.map(flow => ({
    source: id(flow.from + ' (From)'),
    target: id(flow.to + ' (To)'),
    value: flow.moments.length,
  }))
  return { nodes, links }
}

export function previewRange(moment: Moment, duration: number) {
  if (moment.end < 0 || (duration > 0 && moment.start >= duration)) return null
  const point = moment.start === moment.end
  const [from, to] = moment.bounds ?? [0, Infinity]
  const start = Math.max(
    0,
    from,
    moment.start - (point || moment.fromPoint ? 3 : 0)
  )
  const end = Math.min(
    moment.end + (point || moment.toPoint ? 3 : 0),
    to,
    duration > 0 ? duration : Infinity
  )
  return end > start ? { start, end } : null
}
