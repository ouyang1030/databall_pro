import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { calculateKappa } from '../kappa'

/**
 * tools/annotation-compare.html is a standalone page; its DOM-free part sits
 * between CORE-START and CORE-END and is evaluated here as-is.
 */
type Level = 'category' | 'subcategory' | 'label'
interface Row {
  frame: number
  row: number
  c: string
  s: string
  l: string
  n: string
}
interface Tag {
  c: string
  s: string
  l: string
}
interface Instance extends Tag {
  id: number
  r0: number
  r1: number
  notes: string | null
  orig: (Tag & { r0: number; r1: number }) | null
  added?: boolean
}
interface FileData {
  rows: Row[]
  rowCount: number
  frames: Int32Array
  sorted: boolean
  ballStatus: string[]
  lastRow: Map<number, number> | null
}
interface Segment {
  value: string
  start: number
  end: number
  firstRow: number
  lastRow: number
}
interface Choices {
  categories: string[]
  subcategories: Map<string, string[]>
  labels: string[]
}
interface Change extends Tag {
  start: number
  end: number
}
interface Stream<T> {
  push: (chunk: string) => void
  finish: () => T
}
interface Core {
  createCsvReader: () => Stream<FileData>
  buildSegments: (rows: Row[], level: Level) => Segment[]
  instancesFromRows: (rows: Row[]) => Instance[]
  rowsFromInstances: (instances: Instance[], frames: Int32Array) => Row[]
  isEdited: (i: Instance) => boolean
  deleteInstance: (instances: Instance[], id: number) => Instance[]
  changeCounts: (
    base: Instance[],
    current: Instance[]
  ) => { edited: number; added: number; deleted: number }
  overlapping: (
    instances: Instance[],
    t: Tag & { r0: number; r1: number }
  ) => Instance[]
  addInstance: (
    instances: Instance[],
    frames: Int32Array,
    change: Change,
    choices: Choices,
    id: number
  ) => { instances: Instance[]; inst: Instance }
  draftFor: (o: {
    other: Instance[]
    otherFrames: Int32Array
    value: string
    level: Level
    frame: number
    range?: [number, number]
    span: number
    choices: Choices
  }) => {
    c: string | null
    s: string | null
    l: string | null
    start: number
    end: number
    copied: boolean
  }
  tagChoices: (...lists: Instance[][]) => Choices
  applyEdit: (
    instances: Instance[],
    frames: Int32Array,
    id: number,
    change: Change,
    choices: Choices
  ) => { instances: Instance[]; inst: Instance } | null
  frameValues: (
    rows: Row[],
    lastRow: Map<number, number> | null,
    level: Level
  ) => Map<number, string[]>
  ballInPlay: (...files: FileData[]) => {
    inPlay: Set<number>
    missing: boolean
    conflicts: number
  }
  cohenKappa: (
    a: Map<number, string[]>,
    b: Map<number, string[]>,
    inPlay: Set<number>
  ) => {
    kappa: number
    po: number
    pe: number
    n: number
    perValue: Map<string, number>
  }
  rowChanges: (
    base: Instance[],
    current: Instance[],
    baseRows: Row[],
    currentRows: Row[]
  ) => Map<number, Tag & { n: string }>
  createCsvRewriter: (
    changes: Map<number, Tag & { n: string }>,
    frames: Int32Array
  ) => Stream<string[]>
}

const html = readFileSync(
  path.resolve(__dirname, '../../../../../tools/annotation-compare.html'),
  'utf8'
)
const coreSource = html.slice(
  html.indexOf('/* CORE-START'),
  html.indexOf('/* CORE-END */')
)
const core = new Function(
  `${coreSource}
  return { createCsvReader, buildSegments, instancesFromRows, rowsFromInstances,
    isEdited, tagChoices, applyEdit, frameValues, ballInPlay, cohenKappa,
    rowChanges, createCsvRewriter, deleteInstance, changeCounts,
    overlapping, addInstance, draftFor }`
)() as Core

const COLUMN: Record<
  Level,
  'Annotation_Category' | 'Annotation_Subcategory' | 'Annotation_Label'
> = {
  category: 'Annotation_Category',
  subcategory: 'Annotation_Subcategory',
  label: 'Annotation_Label',
}
const LEVELS: Level[] = ['category', 'subcategory', 'label']

interface Span extends Tag {
  start: number
  /** Exclusive. */
  end: number
  notes?: string
}

/** A CSV the way the app exports one: simultaneous annotations by start, end, then order. */
function exportCsv(
  spans: Span[],
  frames: number[],
  opts: { eol?: string; bom?: boolean; notesHeader?: string } = {}
): string {
  const eol = opts.eol ?? '\n'
  const ordered = spans
    .map((s, i) => ({ ...s, i }))
    .sort((a, b) => a.start - b.start || a.end - b.end || a.i - b.i)
  const lines = [
    `${opts.bom ? '﻿' : ''}Frame,Timestamp,Ball_X,Annotation_Category,Annotation_Subcategory,Annotation_Label,${opts.notesHeader ?? 'Annotation_Notes'},Tail`,
  ]
  frames.forEach((f, k) => {
    const on = ordered.filter(s => s.start <= f && f < s.end)
    const cell = (pick: (s: Span) => string) => {
      const v = on.map(pick).join('; ')
      return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
    }
    const ball = k % 3 === 0 ? '"1,5"' : (k / 7).toFixed(3)
    lines.push(
      [
        f,
        (f / 25).toFixed(4),
        ball,
        cell(s => s.c),
        cell(s => s.s),
        cell(s => s.l),
        cell(s => s.notes ?? ''),
        k % 5 === 0 ? '"say ""hi"""' : 'x',
      ].join(',')
    )
  })
  return lines.join(eol) + eol
}

function read(text: string, chunk = 0): FileData {
  const reader = core.createCsvReader()
  if (chunk)
    for (let i = 0; i < text.length; i += chunk)
      reader.push(text.slice(i, i + chunk))
  else reader.push(text)
  return reader.finish()
}

function rewrite(
  text: string,
  changes: Map<number, Tag & { n: string }>,
  chunk = 0,
  frames = read(text).frames
) {
  const writer = core.createCsvRewriter(changes, frames)
  if (chunk)
    for (let i = 0; i < text.length; i += chunk)
      writer.push(text.slice(i, i + chunk))
  else writer.push(text)
  return writer.finish().join('')
}

const range = (from: number, to: number, step = 1) =>
  Array.from(
    { length: Math.ceil((to - from) / step) },
    (_, k) => from + k * step
  )

const tag = (i: Tag) => `${i.c} › ${i.s} › ${i.l}`

/** Rater A from the screenshot: Build up, a two-frame gap, then Progression. */
const gapSpans: Span[] = [
  { c: 'Attacking', s: 'Build up', l: '3-4-3', start: 10, end: 20 },
  { c: 'Attacking', s: 'Progression', l: '3-3-4', start: 22, end: 31 },
  { c: 'Attacking', s: 'Creation', l: '2-3-5', start: 31, end: 36 },
  {
    c: 'Defending',
    s: 'Mid Block',
    l: '4-4-2',
    start: 40,
    end: 50,
    notes: 'tight; compact',
  },
  {
    c: 'Defending Transition',
    s: 'Counterattack',
    l: '4-3-3',
    start: 45,
    end: 48,
  },
]

function load(spans: Span[], frames = range(0, 60)) {
  const text = exportCsv(spans, frames)
  const data = read(text)
  const base = core.instancesFromRows(data.rows)
  return { text, data, base }
}

describe('annotation-compare instances', () => {
  it('rebuilds annotations from rows and writes the same rows back', () => {
    const { data, base } = load(gapSpans)
    expect(base.map(tag)).toEqual(gapSpans.map(tag))
    expect(base.map(i => [i.r0, i.r1])).toEqual(
      gapSpans.map(s => [s.start, s.end])
    )
    const rows = core.rowsFromInstances(base, data.frames)
    expect(rows.map(r => [r.row, r.c, r.s, r.l])).toEqual(
      data.rows.map(r => [r.row, r.c, r.s, r.l])
    )
    for (const level of LEVELS)
      expect(core.buildSegments(rows, level)).toEqual(
        core.buildSegments(data.rows, level)
      )
  })

  it('keeps notes only where the cell splits one part per annotation', () => {
    const { base } = load(gapSpans)
    const mid = base.find(i => i.s === 'Mid Block')
    // Alone on frames 40–44 the note reads whole; its own ";" does not matter.
    expect(mid?.notes).toBe('tight; compact')
    expect(base.find(i => i.s === 'Counterattack')?.notes).toBeNull()
  })

  it('reads a chunked stream like a whole one', () => {
    const { text, data } = load(gapSpans)
    const chunked = read(text, 7)
    expect(chunked.rows).toEqual(data.rows)
    expect([...chunked.frames]).toEqual([...data.frames])
  })

  it('offers every category, subcategories under their category, and every label', () => {
    const a = load(gapSpans).base
    const b = load([
      { c: 'Attacking', s: 'Build Up', l: 'Short Pass', start: 0, end: 5 },
    ]).base
    const choices = core.tagChoices(a, b)
    expect(choices.categories).toEqual([
      'Attacking',
      'Defending',
      'Defending Transition',
    ])
    expect(choices.subcategories.get('Attacking')).toEqual([
      'Build up',
      'Build Up',
      'Creation',
      'Progression',
    ])
    expect(choices.subcategories.get('Defending')).toEqual(['Mid Block'])
    expect(choices.labels).toContain('Short Pass')
    expect(choices.labels).toContain('4-4-2')
  })
})

describe('annotation-compare edits', () => {
  const setup = (spans = gapSpans, frames?: number[]) => {
    const { data, base, text } = load(spans, frames)
    const choices = core.tagChoices(base)
    const find = (s: string) => base.find(i => i.s === s) as Instance
    const edit = (s: string, change: Partial<Change>) => {
      const i = find(s)
      const frame = data.frames
      return core.applyEdit(
        base,
        frame,
        i.id,
        {
          c: i.c,
          s: i.s,
          l: i.l,
          start: frame[i.r0]!,
          end: frame[i.r1 - 1]!,
          ...change,
        },
        choices
      )
    }
    return { data, base, text, choices, find, edit }
  }

  it('closes a gap by moving a start frame', () => {
    const { data, edit } = setup()
    const res = edit('Progression', { start: 20 })
    expect(res).not.toBeNull()
    const rows = core.rowsFromInstances(res!.instances, data.frames)
    const attacking = core
      .buildSegments(rows, 'category')
      .filter(s => s.value === 'Attacking')
    expect(attacking.map(s => [s.start, s.end])).toEqual([[10, 36]])
  })

  it('changes one annotation and leaves the others untouched', () => {
    const { base, edit } = setup()
    const res = edit('Creation', { l: '3-3-4' })!
    expect(res.inst.l).toBe('3-3-4')
    expect(core.isEdited(res.inst)).toBe(true)
    expect(res.inst.orig).toMatchObject({ l: '2-3-5', r0: 31, r1: 36 })
    for (const i of base.filter(i => i.s !== 'Creation'))
      expect(res.instances).toContain(i)
  })

  it('merges with an annotation of the same tag it now touches', () => {
    const { edit } = setup()
    const res = edit('Progression', { s: 'Build up', l: '3-4-3', start: 20 })!
    const buildUp = res.instances.filter(i => i.s === 'Build up')
    expect(buildUp).toHaveLength(1)
    expect([buildUp[0]!.r0, buildUp[0]!.r1]).toEqual([10, 31])
    expect(res.instances).toHaveLength(4)
  })

  it('frees the rows an annotation no longer covers', () => {
    const { data, edit } = setup()
    const res = edit('Mid Block', { end: 41 })!
    const rows = core.rowsFromInstances(res.instances, data.frames)
    expect(rows.find(r => r.row === 42)).toBeUndefined()
    expect(rows.find(r => r.row === 45)?.c).toBe('Defending Transition')
  })

  it('snaps frames to the rows the file has', () => {
    const spans = [{ c: 'A', s: 'B', l: 'C', start: 10, end: 20 }]
    const { data, edit } = setup(spans, range(0, 40, 2))
    const res = edit('B', { start: 13, end: 25 })!
    expect([data.frames[res.inst.r0], data.frames[res.inst.r1 - 1]]).toEqual([
      14, 24,
    ])
    expect(() => edit('B', { start: 13, end: 13 })).toThrow(/no rows/)
  })

  it('refuses an edit that runs into another tag', () => {
    const { edit } = setup()
    expect(() => edit('Progression', { end: 32 })).toThrow(
      /overlaps Attacking › Creation › 2-3-5/
    )
    expect(edit('Progression', { end: 29 })).not.toBeNull()
  })

  it('needs other frames before an annotation that already overlaps can change', () => {
    const { edit } = setup()
    // Counterattack (45–47) lies inside Mid Block (40–49) in the file itself.
    expect(() => edit('Counterattack', { l: '4-4-2' })).toThrow(
      /overlaps Defending › Mid Block › 4-4-2/
    )
    const res = edit('Counterattack', { l: '4-4-2', start: 50, end: 52 })!
    expect([res.inst.r0, res.inst.r1]).toEqual([50, 53])
  })

  it('refuses values outside both files and impossible ranges', () => {
    const { edit } = setup()
    expect(() => edit('Creation', { c: 'Pressing' })).toThrow(/neither file/)
    expect(() => edit('Creation', { s: 'Mid Block' })).toThrow(/never occurs/)
    expect(() => edit('Creation', { l: '9-9-9' })).toThrow(/neither file/)
    expect(() => edit('Creation', { start: 35, end: 31 })).toThrow(
      /after the end/
    )
    expect(edit('Creation', {})).toBeNull()
  })
})

/** Deterministic rater pair with overlaps, gaps and differing frame sets. */
function raterPair() {
  let seed = 11
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  const tags: Tag[] = [
    { c: 'Attacking', s: 'Build up', l: '4-3-3' },
    { c: 'Attacking', s: 'Progression', l: '4-3-3' },
    { c: 'Attacking', s: 'Progression', l: '3-4-3' },
    { c: 'Defending', s: 'Mid Block', l: '4-4-2' },
    { c: 'Defending', s: 'Low Block', l: '5-4-1' },
    { c: 'Attacking Transition', s: 'Counterpressing', l: '4-3-3' },
  ]
  const A: Span[] = []
  const B: Span[] = []
  for (let f = 3; f < 900; ) {
    const t = tags[Math.floor(rnd() * tags.length)]!
    const len = 5 + Math.floor(rnd() * 40)
    A.push({ ...t, start: f, end: f + len })
    const r = rnd()
    if (r < 0.5)
      B.push({ ...t, start: f + Math.floor(rnd() * 5) - 2, end: f + len + 1 })
    else if (r < 0.8)
      B.push({
        ...tags[Math.floor(rnd() * tags.length)]!,
        start: f,
        end: f + len,
      })
    if (rnd() < 0.2) B.push({ ...tags[0]!, start: f + 2, end: f + 9 })
    f += len + Math.floor(rnd() * 12)
  }
  return {
    textA: exportCsv(A, range(0, 950)),
    // B was exported from a shorter clip with one repeated frame.
    textB: exportCsv(B, [...range(0, 400), 399, ...range(400, 920)]),
  }
}

function kappaOf(a: FileData & { cur?: Row[] }, b: FileData, level: Level) {
  return core.cohenKappa(
    core.frameValues(a.cur ?? a.rows, a.lastRow, level),
    core.frameValues(b.rows, b.lastRow, level),
    core.ballInPlay(a, b).inPlay
  )
}

describe('annotation-compare kappa', () => {
  it('equals Reliability’s Cohen κ at every level', () => {
    const { textA, textB } = raterPair()
    const a = read(textA)
    const b = read(textB)
    expect(b.lastRow).not.toBeNull()
    for (const level of LEVELS) {
      const ours = kappaOf(a, b, level)
      const app = calculateKappa(textA, textB, COLUMN[level])
      expect(ours.kappa).toBe(app.kappa)
      expect(ours.po).toBe(app.agreement)
      expect(ours.n).toBe(app.totalFrames)
      expect(ours.kappa).toBeGreaterThan(0)
      expect(ours.kappa).toBeLessThan(1)
    }
  })

  it('after an edit, equals Reliability on the CSV the page would export', () => {
    const { textA, textB } = raterPair()
    const a = read(textA)
    const b = read(textB)
    const base = core.instancesFromRows(a.rows)
    const target = base[3]!
    const res = core.applyEdit(
      base,
      a.frames,
      target.id,
      {
        ...base[0]!,
        start: a.frames[target.r0]! + 2,
        end: a.frames[target.r1 - 1]!,
      },
      core.tagChoices(base)
    )!
    const cur = core.rowsFromInstances(res.instances, a.frames)
    const exported = rewrite(
      textA,
      core.rowChanges(base, res.instances, a.rows, cur)
    )
    for (const level of LEVELS) {
      const ours = kappaOf({ ...a, cur }, b, level)
      const app = calculateKappa(exported, textB, COLUMN[level])
      expect(ours.kappa).toBe(app.kappa)
      expect(ours.kappa).not.toBe(kappaOf(a, b, level).kappa)
    }
  })

  it('treats dead-ball frames exactly as Reliability does', () => {
    const { textA, textB } = raterPair()
    const column = (text: string, name: string, at: (f: number) => string) =>
      text
        .trimEnd()
        .split('\n')
        .map((line, i) => `${line},${i ? at(Number.parseInt(line)) : name}`)
        .join('\n')
    const ball = (dead: (f: number) => boolean) => (f: number) =>
      f % 11 === 0 ? '' : dead(f) ? 'Dead' : 'Alive'
    const statusOf = ball(f => f % 40 < 15)
    // B's project has a slightly different sync.
    const shifted = ball(f => (f + 3) % 40 < 15)
    const period = (f: number) => (f < 300 ? '1' : f < 420 ? '0' : '2')
    const fused = (text: string, at = period) =>
      column(column(text, 'ball_status', statusOf), 'period_id', at)

    const cases: Record<string, [string, string]> = {
      none: [textA, textB],
      both: [
        column(textA, 'ball_status', statusOf),
        column(textB, 'ball_status', statusOf),
      ],
      one: [textA, column(textB, 'ball_status', statusOf)],
      conflicting: [
        column(textA, 'ball_status', statusOf),
        column(textB, 'ball_status', shifted),
      ],
      periods: [fused(textA), fused(textB)],
      onlyPeriod0: [fused(textA, () => '0'), fused(textB, () => '0')],
      periodsWithoutStatus: [
        column(textA, 'period_id', period),
        column(textB, 'period_id', period),
      ],
    }
    const compared = new Map<string, number>()
    for (const [name, [a, b]] of Object.entries(cases)) {
      const files = [read(a, 7), read(b)] as const
      const { missing, conflicts } = core.ballInPlay(...files)
      for (const level of LEVELS) {
        const ours = kappaOf(...files, level)
        const app = calculateKappa(a, b, COLUMN[level])
        expect([ours.kappa, ours.po, ours.n], `${name} ${level}`).toEqual([
          app.kappa,
          app.agreement,
          app.totalFrames,
        ])
        expect([missing, conflicts], name).toEqual([
          app.ballStatusMissing,
          app.ballStatusConflicts,
        ])
      }
      compared.set(name, kappaOf(...files, 'label').n)
    }
    // Each case has to exercise something the others do not.
    const n = (name: string) => compared.get(name)!
    expect(n('both')).toBeLessThan(n('conflicting'))
    expect(n('conflicting')).toBeLessThan(n('none'))
    expect(n('periods')).toBeLessThan(n('both'))
    expect(n('onlyPeriod0')).toBe(n('both'))
    expect(n('periodsWithoutStatus')).toBe(n('none'))
  })

  it('gives each value its binary κ, present or absent per frame', () => {
    const v = (x: string[]) => x
    const mapA = new Map([
      [1, v(['P'])],
      [2, v(['P'])],
      [3, v(['P', 'Q'])],
    ])
    const mapB = new Map([
      [2, v(['P'])],
      [3, v(['Q'])],
      [4, v(['P'])],
    ])
    // Frame 1 is annotated with the ball dead; 5 and 6 are blank in play.
    const { perValue, n } = core.cohenKappa(
      mapA,
      mapB,
      new Set([2, 3, 4, 5, 6])
    )
    expect(n).toBe(6)
    // P: n11 = 1 (frame 2), n12 = 2 (1, 3), n21 = 1 (4), n22 = 2 (5, 6).
    const po = 3 / 6
    const pe = (3 * 2 + 3 * 4) / 36
    expect(perValue.get('P')).toBeCloseTo((po - pe) / (1 - pe), 12)
    // Q: both on frame 3 only → perfect.
    expect(perValue.get('Q')).toBe(1)
  })
})

describe('annotation-compare deletion', () => {
  const setup = () => {
    const { text, data, base } = load(gapSpans)
    const id = (s: string) => base.find(i => i.s === s)!.id
    const rows = (instances: Instance[]) =>
      core.rowsFromInstances(instances, data.frames)
    return { text, data, base, id, rows }
  }

  it('frees the rows and keeps the other annotations on them', () => {
    const { base, id, rows } = setup()
    const after = core.deleteInstance(base, id('Mid Block'))
    expect(after).toHaveLength(base.length - 1)
    const r = rows(after)
    expect(r.find(x => x.row === 42)).toBeUndefined()
    expect(r.find(x => x.row === 46)).toMatchObject({
      c: 'Defending Transition',
      s: 'Counterattack',
    })
    expect(() => core.deleteInstance(after, id('Mid Block'))).toThrow(
      /no longer there/
    )
  })

  it('exports the deletion and keeps κ equal to Reliability', () => {
    const { text, data, base, id, rows } = setup()
    const after = core.deleteInstance(base, id('Mid Block'))
    const changes = core.rowChanges(base, after, data.rows, rows(after))
    expect([...changes.keys()].sort((x, y) => x - y)).toEqual(range(40, 50))
    const out = rewrite(text, changes)
    const lines = out.split('\n')
    expect(lines[41]).toBe('40,1.6000,5.714,,,,,"say ""hi"""')
    expect(lines[46]).toBe(
      '45,1.8000,"1,5",Defending Transition,Counterattack,4-3-3,,"say ""hi"""'
    )
    const other = exportCsv(gapSpans.slice(1), range(0, 60))
    const b = read(other)
    for (const level of LEVELS) {
      const ours = kappaOf({ ...data, cur: rows(after) }, b, level)
      expect(ours.kappa).toBe(calculateKappa(out, other, COLUMN[level]).kappa)
    }
  })

  it('counts deletions apart from annotations a merge absorbed', () => {
    const { data, base, id } = setup()
    const prog = base.find(i => i.s === 'Progression')!
    const merged = core.applyEdit(
      base,
      data.frames,
      prog.id,
      { ...prog, s: 'Build up', l: '3-4-3', start: 20, end: 30 },
      core.tagChoices(base)
    )!.instances
    expect(core.changeCounts(base, merged)).toEqual({
      edited: 1,
      added: 0,
      deleted: 0,
    })
    const both = core.deleteInstance(merged, id('Creation'))
    expect(core.changeCounts(base, both)).toEqual({
      edited: 1,
      added: 0,
      deleted: 1,
    })
    expect(core.changeCounts(base, base)).toEqual({
      edited: 0,
      added: 0,
      deleted: 0,
    })
  })
})

describe('annotation-compare adding', () => {
  const shortPass = {
    c: 'Attacking',
    s: 'Build Up',
    l: 'Short Pass',
    start: 52,
    end: 58,
  }
  const setup = () => {
    const a = load(gapSpans)
    const b = load([...gapSpans.slice(0, 2), shortPass])
    const choices = core.tagChoices(a.base, b.base)
    const draft = (o: Partial<Parameters<Core['draftFor']>[0]>) =>
      core.draftFor({
        other: b.base,
        otherFrames: b.data.frames,
        value: 'Attacking',
        level: 'category',
        frame: 55,
        span: 75,
        choices,
        ...o,
      })
    const add = (change: Change, id = a.base.length) =>
      core.addInstance(a.base, a.data.frames, change, choices, id)
    return { a, b, choices, draft, add }
  }

  it('copies the other rater’s annotation, its frames only on a right-click', () => {
    const { draft } = setup()
    expect(draft({})).toEqual({
      c: 'Attacking',
      s: 'Build Up',
      l: 'Short Pass',
      start: 52,
      end: 57,
      copied: true,
    })
    expect(draft({ range: [50, 59] })).toMatchObject({
      s: 'Build Up',
      start: 50,
      end: 59,
    })
  })

  it('prefills only the row’s value when the other rater has none there', () => {
    const { draft } = setup()
    const empty = { c: null, s: null, l: null }
    expect(draft({ value: 'Defending', frame: 3 })).toEqual({
      ...empty,
      c: 'Defending',
      start: 3,
      end: 77,
      copied: false,
    })
    expect(
      draft({ value: 'Mid Block', level: 'subcategory', frame: 3 })
    ).toMatchObject({ c: 'Defending', s: 'Mid Block', l: null })
    expect(draft({ value: '4-4-2', level: 'label', frame: 3 })).toMatchObject({
      ...empty,
      l: '4-4-2',
    })
    expect(draft({ value: '(none)', frame: 3 })).toMatchObject(empty)
  })

  it('adds, merges with its own tag and refuses an overlap with another', () => {
    const { a, add } = setup()
    const res = add({
      c: 'Attacking',
      s: 'Build up',
      l: '3-4-3',
      start: 20,
      end: 21,
    })
    const buildUp = res.instances.filter(i => i.s === 'Build up')
    expect(buildUp.map(i => [i.r0, i.r1, i.added])).toEqual([[10, 22, true]])
    expect(core.changeCounts(a.base, res.instances)).toEqual({
      edited: 0,
      added: 1,
      deleted: 0,
    })
    expect(() =>
      add({ c: 'Defending', s: 'Mid Block', l: '4-4-2', start: 30, end: 33 })
    ).toThrow(/overlaps Attacking › Progression › 3-3-4, Attacking › Creation/)
    expect(
      core.overlapping(a.base, { ...shortPass, r0: 30, r1: 34 }).map(i => i.s)
    ).toEqual(['Progression', 'Creation'])
  })

  it('stays counted as added when edited afterwards', () => {
    const { a, add, choices } = setup()
    const res = add(shortPass)
    const edited = core.applyEdit(
      res.instances,
      a.data.frames,
      res.inst.id,
      { ...shortPass, end: 55 },
      choices
    )!
    expect(core.changeCounts(a.base, edited.instances)).toEqual({
      edited: 0,
      added: 1,
      deleted: 0,
    })
  })

  it('exports the rows it covers and keeps κ equal to Reliability', () => {
    const { a, b, add } = setup()
    const res = add(shortPass)
    const cur = core.rowsFromInstances(res.instances, a.data.frames)
    const changes = core.rowChanges(a.base, res.instances, a.data.rows, cur)
    expect([...changes.keys()]).toEqual(range(52, 59))
    const out = rewrite(a.text, changes)
    expect(out.split('\n')[53]).toBe(
      '52,2.0800,7.429,Attacking,Build Up,Short Pass,,x'
    )
    for (const level of LEVELS)
      expect(kappaOf({ ...a.data, cur }, b.data, level).kappa).toBe(
        calculateKappa(out, b.text, COLUMN[level]).kappa
      )
  })
})

describe('annotation-compare export', () => {
  const variants = [
    { name: 'LF', eol: '\n', bom: false },
    { name: 'CRLF with BOM', eol: '\r\n', bom: true },
  ]
  for (const opts of variants) {
    it(`writes untouched files back byte for byte (${opts.name})`, () => {
      const text = exportCsv(gapSpans, range(0, 60), opts)
      expect(rewrite(text, new Map(), 5)).toBe(text)
    })

    it(`changes only the edited rows' annotation cells (${opts.name})`, () => {
      const text = exportCsv(gapSpans, range(0, 60), opts)
      const data = read(text)
      const base = core.instancesFromRows(data.rows)
      const prog = base.find(i => i.s === 'Progression')!
      const res = core.applyEdit(
        base,
        data.frames,
        prog.id,
        { ...prog, start: 20, end: 30 },
        core.tagChoices(base)
      )!
      const cur = core.rowsFromInstances(res.instances, data.frames)
      const changes = core.rowChanges(base, res.instances, data.rows, cur)
      expect([...changes.keys()].sort((x, y) => x - y)).toEqual([20, 21])
      const out = rewrite(text, changes, 11)
      const before = text.split(opts.eol)
      const after = out.split(opts.eol)
      expect(after).toHaveLength(before.length)
      const differing = before.flatMap((line, k) =>
        line === after[k] ? [] : [k]
      )
      // Line 0 is the header; data row r is line r + 1.
      expect(differing).toEqual([21, 22])
      expect(after[21]).toBe(
        '20,0.8000,2.857,Attacking,Progression,3-3-4,,"say ""hi"""'
      )
      expect(after[22]).toBe('21,0.8400,"1,5",Attacking,Progression,3-3-4,,x')

      const again = read(out)
      const reloaded = core.instancesFromRows(again.rows)
      expect(reloaded.map(i => [tag(i), i.r0, i.r1])).toEqual(
        res.instances.map(i => [tag(i), i.r0, i.r1])
      )
    })
  }

  it('refuses a file whose rows no longer match the loaded one', () => {
    const loaded = read(exportCsv(gapSpans, range(0, 60))).frames
    for (const frames of [range(1, 61), range(0, 59), range(0, 61)])
      expect(() =>
        rewrite(exportCsv(gapSpans, frames), new Map(), 7, loaded)
      ).toThrow(/no longer matches/)
  })

  it('leaves a non-standard notes column alone', () => {
    const text = exportCsv(gapSpans, range(0, 60), {
      notesHeader: 'Annotation_Notes;;;;',
    })
    const data = read(text)
    const base = core.instancesFromRows(data.rows)
    const mid = base.find(i => i.s === 'Mid Block')!
    const res = core.applyEdit(
      base,
      data.frames,
      mid.id,
      { ...mid, l: '4-3-3', start: 40, end: 44 },
      core.tagChoices(base)
    )!
    const cur = core.rowsFromInstances(res.instances, data.frames)
    const out = rewrite(
      text,
      core.rowChanges(base, res.instances, data.rows, cur)
    )
    expect(out.split('\n')[41]).toBe(
      '40,1.6000,5.714,Defending,Mid Block,4-3-3,tight; compact,"say ""hi"""'
    )
  })

  it('rewrites notes beside the annotations of a changed row', () => {
    const { text, data, base } = load(gapSpans)
    const tr = base.find(i => i.s === 'Counterattack')!
    const after = core.deleteInstance(base, tr.id)
    const cur = core.rowsFromInstances(after, data.frames)
    const changes = core.rowChanges(base, after, data.rows, cur)
    expect([...changes.keys()]).toEqual([45, 46, 47])
    // Counterattack's own note was never readable apart; Mid Block's was.
    expect(rewrite(text, changes).split('\n')[46]).toBe(
      '45,1.8000,"1,5",Defending,Mid Block,4-4-2,tight; compact,"say ""hi"""'
    )
  })
})
