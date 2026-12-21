import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildFifaLayout } from '@/features/codewindow/fifaLayouts'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { EventDistributionDialog } from './EventDistributionDialog'
import { PhysicalMetricsDialog } from './PhysicalMetricsDialog'
import { PlayerHeatmapDialog } from './PlayerHeatmapDialog'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { mockProject, mockAnnotation } from '@/test/mocks'
import { commands } from '@/lib/tauri-bindings'
import type { TeamSide } from '@/lib/bindings'

vi.mock('@/lib/tauri-bindings', () => import('@/lib/bindings'))

const layout = buildFifaLayout('phase', [], {
  events: 'Events',
  home: 'Home',
  away: 'Away',
  ungrouped: 'No group',
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useCodeWindowStore.setState(useCodeWindowStore.getInitialState())
  useTrackingStore.setState(useTrackingStore.getInitialState())
  useProjectStore.setState(useProjectStore.getInitialState())
  useAnnotationStore.setState(useAnnotationStore.getInitialState())
  usePlaybackStore.setState(usePlaybackStore.getInitialState())
})

describe('analysis dialogs with a FIFA code window', () => {
  it.each([
    { Dialog: EventDistributionDialog },
    { Dialog: PhysicalMetricsDialog },
    { Dialog: PlayerHeatmapDialog },
  ])(
    '$Dialog.name opens and lets the user select a possession category',
    async ({ Dialog }) => {
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
      useCodeWindowStore.setState({ layout })
      useTrackingStore.setState({ hasData: true })
      const user = userEvent.setup()
      render(<Dialog open onOpenChange={vi.fn()} />)

      const [, category, subcategory] = screen.getAllByRole('combobox')
      await user.click(category!)
      await user.click(screen.getByRole('option', { name: 'In Possession' }))
      expect(category).toHaveTextContent('In Possession')
      expect(subcategory).toBeEnabled()
    }
  )
})

const players = [
  { playerId: '1', teamId: '20', side: 'home', name: 'Ana', jersey: 10 },
  { playerId: '2', teamId: '10', side: 'away', name: 'Eve', jersey: 9 },
] as const

function phase(label: string, startFrame: number, endFrame: number) {
  return {
    ...mockAnnotation,
    coderId: 'FIFA',
    label,
    startFrame,
    endFrame,
    category: label.endsWith('PRESS') ? 'Out of Possession' : 'In Possession',
    subcategory: label.split('_')[1]!,
  }
}

function pass(teamId: string | null, timestamp: number) {
  return {
    eventId: String(timestamp) + teamId,
    timestamp,
    eventType: 'pass',
    periodId: 1,
    subtype: null,
    receiverId: null,
    outcome: null,
    teamId,
    teamSide: null,
    playerId: null,
    frameId: null,
    x: teamId === '10' ? -timestamp : timestamp,
    y: 1,
  }
}

async function select(index: number, name: string) {
  const user = userEvent.setup()
  await user.click(screen.getAllByRole('combobox')[index]!)
  await user.click(screen.getByRole('option', { name }))
}

describe('imported phases without a code window', () => {
  beforeEach(() => {
    useProjectStore.setState({ currentProject: mockProject })
    usePlaybackStore.setState({ frameIndex: { fps: 25, count: 0, ptsMs: [] } })
    useCodeWindowStore.setState({ layout: null })
    useAnnotationStore.setState({
      annotations: [
        { ...mockAnnotation, coderId: 'FIFA', label: 'XA_10 Ana' },
        { ...mockAnnotation, coderId: 'FIFA', label: 'XB_9 Eve' },
        phase('XA_BUILD UP', 25, 75),
        phase('XA_PROGRESSION', 50, 100),
        phase('XB_PRESS', 25, 75),
        phase('XB_BUILD UP', 125, 150),
        { ...phase('XA_BUILD UP', 125, 150), coderId: 'user' },
        { ...phase('XB_BUILD UP', 25, 75), projectId: 'other' },
      ],
    })
    useTrackingStore.setState({
      hasData: true,
      syncOffset: 1,
      driftRate: 2,
      trackedPlayers: [...players],
      providerAnalysis: {
        teams: [
          { teamId: '20', side: 'Home', name: 'Reds' },
          { teamId: '10', side: 'Away', name: 'Blues' },
        ],
        players: [...players],
        periodStarts: [],
        events: [
          pass('20', 5),
          pass('10', 5),
          pass('20', 12),
          { ...pass('10', 12), eventType: 'shot' },
          pass(null, 5),
        ],
      },
    })
  })

  it('matches each event to its own team, including in the all-teams view', async () => {
    render(<EventDistributionDialog open onOpenChange={vi.fn()} />)
    const dots = () =>
      [...document.querySelectorAll('circle[cx][cy="-1"]')].map(dot => {
        expect(dot).not.toHaveAttribute('stroke')
        return [dot.getAttribute('cx'), dot.getAttribute('fill')]
      })
    expect(screen.getAllByRole('combobox')).toHaveLength(3)
    expect(dots()).toHaveLength(5)
    await select(1, 'In Possession')
    await select(2, 'BUILD UP')
    expect(dots()).toEqual([
      ['5', '#C084FC'],
      ['-12', '#F97316'],
    ])
    await select(0, 'Blues')
    expect(dots()).toEqual([['-12', '#F97316']])
    await select(1, 'Out of Possession')
    await select(2, 'PRESS')
    expect(dots()).toEqual([['-5', '#C084FC']])
  })

  it('can assign an unresolved phase-only code without guessing its team', async () => {
    useAnnotationStore.setState({
      annotations: [
        phase('XA_BUILD UP', 25, 75),
        phase('XB_BUILD UP', 125, 150),
      ],
    })
    render(<EventDistributionDialog open onOpenChange={vi.fn()} />)
    await select(1, 'In Possession')
    expect(document.querySelectorAll('circle[cy="-1"]')).toHaveLength(0)
    await select(3, 'Home')
    expect(document.querySelectorAll('circle[cy="-1"]')).toHaveLength(1)
    await select(4, 'Away')
    expect(document.querySelectorAll('circle[cy="-1"]')).toHaveLength(2)
  })

  it('offers the ten FIFA phases across both categories after switching templates', async () => {
    const user = userEvent.setup()
    render(<EventDistributionDialog open onOpenChange={vi.fn()} />)
    await select(1, 'In Possession')
    act(() =>
      useCodeWindowStore.setState({
        layout: buildFifaLayout('event', [], {
          events: 'Events',
          home: 'Home',
          away: 'Away',
          ungrouped: 'Other',
        }),
      })
    )
    await user.click(screen.getByRole('combobox', { name: 'Subcategory' }))
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual([
      'All',
      'BUILD UP',
      'PROGRESSION',
      'FINAL THIRD',
      'COUNTER ATTACK',
      'ATTACKING TRANSITION',
    ])
    await user.keyboard('{Escape}')
    await select(1, 'Out of Possession')
    await user.click(screen.getByRole('combobox', { name: 'Subcategory' }))
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual([
      'All',
      'PRESS',
      'BLOCK',
      'COUNTER PRESS',
      'DEFENSIVE TRANSITION',
      'RECOVERY',
    ])
  })

  it('uses the selected player’s side when filtering the same samples', async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    vi.spyOn(commands, 'loadPlayerTrack').mockResolvedValue({
      status: 'ok',
      data: [3, 7, 9, 12].map(timestamp => ({ timestamp, x: 1, y: 2 })),
    })
    render(<PlayerHeatmapDialog open onOpenChange={vi.fn()} />)
    await select(1, 'In Possession')
    await select(2, 'BUILD UP')
    await select(0, 'Ana')
    await screen.findByText(/2 data points/)
    await select(0, 'Eve')
    await screen.findByText(/1 data points/)
  })

  it('merges overlaps per side and keeps only that side’s physical metrics', async () => {
    const row = (side: TeamSide, distance: number) => ({
      ...players[side === 'home' ? 0 : 1],
      totalDistanceKm: distance,
      walkDistanceKm: 0,
      jogDistanceKm: 0,
      runDistanceKm: 0,
      hsrDistanceKm: 0,
      sprintDistanceKm: 0,
      maxSpeed: 0,
      avgSpeed: 0,
    })
    const metrics = vi
      .spyOn(commands, 'computePhysicalMetrics')
      .mockImplementation(async (_, ranges) => ({
        status: 'ok',
        data: [
          row('home', ranges?.[0]?.[0] === 3000 ? 1 : 99),
          row('away', ranges?.[0]?.[0] === 11000 ? 2 : 99),
        ],
      }))
    const timeline = vi
      .spyOn(commands, 'computeTeamDistanceTimeline')
      .mockResolvedValue({ status: 'ok', data: [] })
    render(<PhysicalMetricsDialog open onOpenChange={vi.fn()} />)
    await screen.findByText('Ana')
    await select(1, 'In Possession')
    await screen.findByText('1.00')
    expect(screen.getByText('Distance by Speed Zone')).toBeInTheDocument()
    expect(screen.getByText('2.00')).toBeInTheDocument()
    expect(screen.getByTitle('Reds')).toHaveStyle({ background: '#EF4444' })
    expect(screen.getByTitle('Blues')).toHaveStyle({ background: '#3B82F6' })
    expect(screen.queryByText('99.00')).not.toBeInTheDocument()
    expect(metrics).toHaveBeenCalledWith(mockProject.id, [[3000, 9000]])
    expect(metrics).toHaveBeenCalledWith(mockProject.id, [[11000, 13000]])
    expect(timeline).toHaveBeenCalledTimes(1)
    await select(2, 'FINAL THIRD')
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    expect(metrics).toHaveBeenCalledTimes(3)
  })
})
