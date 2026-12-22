import { expect, test } from 'vitest'
import { mockAnalysis, mockAnnotation, mockEvent } from '@/test/mocks'
import { inScope, statSources, type StatRow } from '../statSources'
import { buildSunburstData, transitions, previewRange } from '../stats'

const input = {
  index: { fps: 25, count: 0, ptsMs: [] },
  syncOffset: 0,
  driftRate: 1,
  success: 'Yes',
  failure: 'No',
  sides: { home: 'Home', away: 'Away' },
  annotations: [],
  analysis: null,
}

test('offers only imported dimensions, with each qualifier combination counted once', () => {
  const fifa = { ...mockAnnotation, coderId: 'FIFA', team: 'home' as const }
  const sources = statSources({
    ...input,
    annotations: [
      {
        ...fifa,
        schemeVersion: 'FIFA-player-v2',
        category: 'XA',
        subcategory: '10 Ana',
        label: '',
        qualifiers: [
          { group: 'PASS', text: 'Done' },
          { group: 'UNITS', text: '2' },
        ],
      },
      {
        ...fifa,
        schemeVersion: 'FIFA-event-v2',
        category: 'THROW IN',
        subcategory: null,
        label: 'THROW IN',
      },
      {
        ...fifa,
        schemeVersion: 'FIFA-phase-v2',
        label: '',
        category: 'Out of Possession',
        subcategory: 'PRESS',
        qualifiers: [
          { group: 'Direction', text: 'Right' },
          { group: 'Direction', text: 'Left' },
          { group: 'Direction', text: 'Right' },
        ],
      },
      // The first import format: a plain annotation.
      { ...mockAnnotation, coderId: 'FIFA', label: 'XA_PRESS' },
    ],
  })
  expect(sources.map(s => s.kind)).toEqual([
    'phase',
    'player',
    'event',
    'annotations',
  ])
  const [phase, player, event, manual] = sources
  expect(phase!.defaults).toEqual(['possession', 'phase'])
  expect(phase!.transition).toBe('phase')
  const tree = buildSunburstData(
    phase!.rows,
    ['q:Direction', 'phase'],
    'frequency',
    '-'
  )
  expect(tree.children).toMatchObject([
    { name: 'Left · Right', value: 1, children: [{ name: 'PRESS', value: 1 }] },
  ])
  // No team names in the dataset: the side's word.
  expect(player!.rows[0]!.fields).toMatchObject({
    team: 'Home',
    player: '10 Ana',
    action: 'PASS',
    'q:PASS': 'Done',
    'q:UNITS': '2',
  })
  expect(player!.rows[0]!.caption).toBe('Home · 10 Ana · PASS')
  expect(event!.dimensions).toEqual(['eventType', 'team'])
  expect(manual!.defaults).toEqual(['category', 'label'])
  expect(manual!.rows).toHaveLength(1)
  expect(statSources(input)).toEqual([])
})

test('gives your annotations with a team a team choice, named by the dataset', () => {
  const [manual] = statSources({
    ...input,
    analysis: {
      ...mockAnalysis,
      teams: [
        { teamId: 't1', side: 'Home', name: 'Ajax' },
        { teamId: 't2', side: 'Away', name: null },
      ],
      players: [],
      periodStarts: [],
      events: [],
    },
    annotations: [
      { ...mockAnnotation, id: 'a', team: 'home' },
      { ...mockAnnotation, id: 'b', team: 'away' },
      { ...mockAnnotation, id: 'c', team: null },
    ],
  })
  expect(manual!.kind).toBe('annotations')
  expect([...manual!.teams]).toEqual([
    ['home', 'Ajax'],
    ['away', 'Away'],
  ])
  expect(manual!.rows.map(row => row.team)).toEqual(['home', 'away', null])
})

test('applies sync once, keeps stoppage time within the correct half and preserves VFR clip duration', () => {
  const [match, manual] = statSources({
    ...input,
    index: { fps: 25, count: 3, ptsMs: [0, 1400000, 1400200] },
    annotations: [{ ...mockAnnotation, startFrame: 1, endFrame: 2 }],
    syncOffset: 10,
    driftRate: 2,
    analysis: {
      ...mockAnalysis,
      periodStarts: [
        [1, 10],
        [2, 3010],
      ],
      events: [
        {
          ...mockEvent,
          eventId: '1',
          timestamp: 3010,
          periodId: 2,
          eventType: 'pass',
          frameId: null,
          subtype: 'cross',
          teamId: null,
          teamSide: null,
          playerId: null,
          receiverId: 'p2',
          x: null,
          y: null,
          outcome: false,
        },
      ],
    },
  })
  const row = match!.rows[0]!
  expect(row.start).toBe(1500)
  expect(row.fields).toEqual({
    eventType: 'pass',
    subtype: 'cross',
    receiver: 'p2',
    outcome: 'No',
  })
  expect(inScope(row, '45-60')).toBe(true)
  expect(inScope(row, 'fh')).toBe(false)
  expect(inScope(manual!.rows[0]!, '30-45')).toBe(true)
  expect(
    buildSunburstData(manual!.rows, ['label'], 'duration', '-').value
  ).toBeCloseTo(0.2)
})

function row(
  name: string,
  start: number,
  team = 'x',
  period = 1,
  end = start
): StatRow {
  return {
    start,
    end,
    caption: name,
    team,
    side: null,
    period,
    periodSeconds: start,
    fields: { label: name },
  }
}
test('isolates streams and computes origin shares before limiting the chart', () => {
  const flows = transitions(
    [
      row('A', 1),
      row('Z', 1, 'y'),
      row('B', 3),
      row('C', 4, 'x', 2),
      row('A', 6, 'x', 2),
      row('D', 7, 'x', 2),
      row('E', 7, 'x', 2, 9),
      row('F', 8, 'x', 2),
      row('', 9, 'x', 2),
      row('G', 10, 'x', 2),
    ],
    'label',
    10,
    true
  )
  expect(flows.map(f => [f.from, f.to, f.share])).toEqual([
    ['A', 'B', 0.5],
    ['C', 'A', 1],
    ['A', 'D', 0.5],
  ])
  expect(previewRange(flows[0]!.moments[0]!, 20)).toEqual({ start: 0, end: 6 })
})
test('keeps interval boundaries and trims point clips to available media', () => {
  expect(previewRange(row('A', 12, 'x', 1, 14), 20)).toEqual({
    start: 12,
    end: 14,
  })
  expect(previewRange(row('A', 19), 20)).toEqual({ start: 16, end: 20 })
  expect(previewRange(row('A', 20), 20)).toBeNull()
  expect(previewRange(row('A', -1), 20)).toBeNull()
})
