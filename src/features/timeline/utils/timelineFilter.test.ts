import { describe, expect, it } from 'vitest'
import type { Annotation, FifaRowKind } from '@/lib/bindings'
import {
  chosenSources,
  codeOptions,
  codeState,
  defaultSources,
  fifaKindsOf,
  filterCount,
  isOffered,
  matchesTimelineFilter,
  NO_FILTER,
  resolveFilter,
  storedTimelineFilter,
  toggledCode,
  type CodeChoice,
  type CodeNode,
  type TimelineFilter,
} from './timelineFilter'

const make = (
  id: string,
  category: string,
  subcategory: string | null,
  label: string,
  extra: Partial<Annotation> = {}
): Annotation => ({
  id,
  projectId: 'p1',
  category,
  subcategory,
  label,
  startFrame: 0,
  endFrame: 90,
  coderId: 'user',
  schemeVersion: 'codewindow-1.0',
  notes: null,
  qualifiers: [],
  team: null,
  clipPath: null,
  createdAt: '',
  updatedAt: '',
  ...extra,
})

const fifa = { coderId: 'FIFA', schemeVersion: 'FIFA-phase-v2' }
const all = [
  make('short', 'In Possession', 'Build up', 'Short', { notes: 'good' }),
  make('long', 'In Possession', 'Build up', 'Long'),
  make('final', 'In Possession', 'Final third', 'Cross', { endFrame: null }),
  make('press', 'Press', null, 'Press', { notes: '  ' }),
  make('fifa', 'In Possession', 'BUILD UP', '', fifa),
]
const own = (...path: (string | null)[]): CodeChoice => ({ source: null, path })
const ids = (filter: Partial<TimelineFilter>) =>
  all
    .filter(a => matchesTimelineFilter(a, { ...NO_FILTER, ...filter }))
    .map(a => a.id)
const find = (nodes: CodeNode[], ...path: (string | null)[]): CodeNode => {
  const flat = (list: CodeNode[]): CodeNode[] =>
    list.flatMap(node => [node, ...flat(node.children)])
  const node = flat(nodes).find(
    n => JSON.stringify(n.path) === JSON.stringify(path)
  )
  if (!node) throw new Error(path.join('/'))
  return node
}

describe('matchesTimelineFilter', () => {
  it('takes everything below a chosen code, of its source only', () => {
    expect(ids({ codes: [own('In Possession')] })).toEqual([
      'short',
      'long',
      'final',
    ])
    expect(
      ids({ codes: [{ source: 'phase', path: ['In Possession'] }] })
    ).toEqual(['fifa'])
  })

  it('combines codes with OR and the other parts with AND', () => {
    const codes = [own('In Possession', 'Build up'), own('Press')]
    expect(ids({ codes })).toEqual(['short', 'long', 'press'])
    expect(ids({ codes, hasNotes: true })).toEqual(['short'])
  })

  it('finds annotations without an end frame', () => {
    expect(ids({ openEnded: true })).toEqual(['final'])
  })
})

describe('codeOptions', () => {
  it('lists the codes as trees without levels that repeat', () => {
    const options = codeOptions(all, [])
    expect(options.map(node => [node.source, node.path])).toEqual([
      [null, ['In Possession']],
      [null, ['Press']],
      ['phase', ['In Possession']],
    ])
    expect(find(options, 'Press').children).toEqual([])
    expect(
      find(options, 'In Possession', 'Build up').children.map(n => n.path[2])
    ).toEqual(['Long', 'Short'])
    expect(find(options, 'In Possession', 'BUILD UP').children).toEqual([])
  })

  it('keeps a chosen code no annotation carries any more', () => {
    expect(find(codeOptions([], [own('Gone')]), 'Gone')).toBeTruthy()
  })
})

describe('toggledCode', () => {
  const options = codeOptions(all, [])
  const buildUp = find(options, 'In Possession', 'Build up')
  const short = find(options, 'In Possession', 'Build up', 'Short')
  const long = find(options, 'In Possession', 'Build up', 'Long')
  const top = find(options, 'In Possession')

  it('puts a parent in place of its chosen children', () => {
    const one = toggledCode([], short, options)
    expect(codeState(buildUp, one)).toBe('partial')
    expect(toggledCode(one, buildUp, options)).toEqual([
      own('In Possession', 'Build up'),
    ])
  })

  it('keeps the other children when one below a parent goes', () => {
    const rest = toggledCode([own('In Possession')], short, options)
    expect(rest).toHaveLength(2)
    expect(rest).toContainEqual(own('In Possession', 'Build up', 'Long'))
    expect(rest).toContainEqual(own('In Possession', 'Final third'))
    expect(codeState(top, rest)).toBe('partial')
  })

  it('clears a parent whose children are all chosen', () => {
    const both = toggledCode(toggledCode([], short, options), long, options)
    expect(codeState(buildUp, both)).toBe('on')
    expect(toggledCode(both, buildUp, options)).toEqual([])
  })
})

describe('resolveFilter', () => {
  const whole = { teams: true, times: true }
  const resolve = (
    filter: Partial<TimelineFilter>,
    kinds: FifaRowKind[],
    has = whole
  ) => resolveFilter({ ...NO_FILTER, ...filter }, { kinds, ...has })

  it('shows yours and the FIFA phases until others are chosen', () => {
    expect(defaultSources(['phase', 'event', 'player'])).toEqual([
      null,
      'phase',
    ])
    expect(defaultSources(['event'])).toEqual([null, 'event'])
    expect(defaultSources([])).toEqual([null])
    const { filter, sources } = resolve({}, ['phase', 'event'])
    expect(sources).toEqual([null, 'phase'])
    expect(filterCount(filter)).toBe(0)
  })

  it('counts a choice of sources, but not the usual one', () => {
    const kinds: FifaRowKind[] = ['phase', 'event', 'player']
    expect(chosenSources(['phase', null], kinds)).toBeUndefined()
    expect(chosenSources(['player', 'event', null], kinds)).toEqual([
      null,
      'event',
      'player',
    ])
    const { filter, sources } = resolve({ sources: ['event'] }, kinds)
    expect(sources).toEqual(['event'])
    expect(filterCount(filter)).toBe(1)
  })

  it('falls back when a chosen source is gone, without FIFA data to yours', () => {
    const sources = ['event' as const]
    expect(resolve({ sources }, ['phase']).sources).toEqual([null, 'phase'])
    const own = resolve({ sources }, [])
    expect(own.sources).toEqual([null])
    expect(own.filter.sources).toBeUndefined()
  })

  it('leaves out a team or a time the project cannot tell apart', () => {
    const chosen = { team: 'home', time: 'fh' } as const
    expect(resolve(chosen, []).filter).toMatchObject(chosen)
    expect(
      filterCount(resolve(chosen, [], { teams: false, times: false }).filter)
    ).toBe(0)
  })

  it('leaves out the codes of the sources not shown', () => {
    const codes = [
      own('Press'),
      { source: 'phase' as const, path: ['In Possession'] },
    ]
    const kinds: FifaRowKind[] = ['phase', 'event']
    expect(resolve({ codes }, kinds).filter.codes).toEqual(codes)
    expect(
      resolve({ codes, sources: [null, 'event'] }, kinds).filter.codes
    ).toEqual([own('Press')])
  })

  it('keeps an unavailable final code instead of matching every annotation', () => {
    const codes = [{ source: 'phase' as const, path: ['Press'] }]
    expect(resolve({ codes }, []).filter.codes).toEqual(codes)
  })
})

it('offers the annotations of the sources, and of the team or none', () => {
  const home = make('home', 'Press', null, 'Press', { team: 'home' })
  const away = make('away', 'Press', null, 'Press', { ...fifa, team: 'away' })
  const free = make('free', 'Press', null, 'Press')
  const offered = (...args: [(FifaRowKind | null)[], ('home' | 'away')?]) =>
    [home, away, free]
      .filter(a => isOffered(a, args[0], args[1]))
      .map(a => a.id)
  expect(fifaKindsOf([home, away, free])).toEqual(['phase'])
  expect(offered([null])).toEqual(['home', 'free'])
  expect(offered([null, 'phase'])).toEqual(['home', 'away', 'free'])
  expect(offered([null, 'phase'], 'away')).toEqual(['away', 'free'])
})

it('restores stored sources and team, dropping unknown ones', () => {
  expect(
    storedTimelineFilter({ sources: [null, 'player', 'video'], team: 'away' })
  ).toEqual({ ...NO_FILTER, sources: [null, 'player'], team: 'away' })
  expect(
    filterCount(
      storedTimelineFilter({ sources: ['video'], team: 'XA' }) ?? NO_FILTER
    )
  ).toBe(0)
})
