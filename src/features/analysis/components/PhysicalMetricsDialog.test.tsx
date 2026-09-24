import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PhysicalMetricsDialog } from './PhysicalMetricsDialog'
import { vi, describe, it, expect, beforeEach } from 'vitest'
import { mockProject } from '@/test/mocks'
import type {
  PlayerPhysicalMetrics,
  TeamDistanceTimeSeries,
} from '@/lib/bindings'

const mockMetrics: PlayerPhysicalMetrics[] = [
  {
    playerId: 'Player1',
    teamId: 'Home',
    side: 'home',
    totalDistanceKm: 10.5,
    walkDistanceKm: 4.0,
    jogDistanceKm: 3.5,
    runDistanceKm: 1.8,
    hsrDistanceKm: 0.9,
    sprintDistanceKm: 0.3,
    maxSpeed: 8.5,
    avgSpeed: 4.2,
  },
  {
    playerId: 'Player2',
    teamId: 'Away',
    side: 'away',
    totalDistanceKm: 9.8,
    walkDistanceKm: 3.8,
    jogDistanceKm: 3.2,
    runDistanceKm: 1.6,
    hsrDistanceKm: 0.7,
    sprintDistanceKm: 0.5,
    maxSpeed: 7.8,
    avgSpeed: 3.9,
  },
]

const mockTimeline: TeamDistanceTimeSeries[] = [
  { teamId: 'Home', side: 'home', minute: 0, distanceKm: 0.1 },
  { teamId: 'Away', side: 'away', minute: 0, distanceKm: 0.08 },
  { teamId: 'Home', side: 'home', minute: 1, distanceKm: 0.12 },
  { teamId: 'Away', side: 'away', minute: 1, distanceKm: 0.11 },
]

// Mock i18n
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { resolvedLanguage: 'en' },
    t: (key: string, options?: { column?: string }) => {
      const map: Record<string, string> = {
        'analysis.metrics.title': 'Physical Metrics',
        'analysis.metrics.description': 'Player physical performance metrics',
        'analysis.metrics.noData':
          'Import tracking data to compute physical metrics.',
        'analysis.metrics.team': 'Team',
        'analysis.metrics.allPlayers': 'All Players',
        'analysis.metrics.cumulativeDistance': 'Cumulative Distance',
        'analysis.metrics.distanceByZone': 'Distance by Speed Zone',
        'analysis.metrics.timeMin': 'Time (min)',
        'analysis.metrics.distanceKm': 'Distance (km)',
        'analysis.metrics.noMatch': 'No matching players',
        'analysis.metrics.table.player': 'Player',
        'analysis.metrics.table.team': 'Team',
        'analysis.metrics.table.total': 'Total',
        'analysis.metrics.table.walk': 'Walk',
        'analysis.metrics.table.jog': 'Jog',
        'analysis.metrics.table.run': 'Run',
        'analysis.metrics.table.hsr': 'HSR',
        'analysis.metrics.table.sprint': 'Sprint',
        'analysis.metrics.table.maxSpd': 'Max Speed',
        'analysis.metrics.table.avgSpd': 'Avg Speed',
        'analysis.metrics.sortBy': 'Sort by {{column}}',
        'analysis.metrics.zones.title': 'Speed zone definitions',
        'analysis.metrics.zones.walk': 'Walk: 0–7 km/h',
        'analysis.metrics.zones.jog': 'Jog: 7–14 km/h',
        'analysis.metrics.zones.run': 'Run: 14–20 km/h',
        'analysis.metrics.zones.hsr': 'HSR: 20–25 km/h',
        'analysis.metrics.zones.sprint': 'Sprint: above 25 km/h',
      }
      return (map[key] || key).replace(
        '{{column}}',
        options?.column ?? '{{column}}'
      )
    },
  }),
}))

const mockComputePhysicalMetrics = vi
  .fn()
  .mockResolvedValue({ status: 'ok', data: mockMetrics })

const mockComputeTeamDistanceTimeline = vi
  .fn()
  .mockResolvedValue({ status: 'ok', data: mockTimeline })

vi.mock('@/shared/stores/projectStore', () => ({
  useProjectStore: vi.fn(selector => selector({ currentProject: mockProject })),
}))

vi.mock('@/shared/stores/trackingStore', () => ({
  useTrackingStore: vi.fn(selector =>
    selector({ hasData: true, syncOffset: 0, driftRate: 1.0 })
  ),
}))

vi.mock('@/shared/stores/annotationStore', () => ({
  useAnnotationStore: vi.fn(selector => selector({ annotations: [] })),
}))

vi.mock('@/shared/stores/codeWindowStore', () => ({
  useCodeWindowStore: vi.fn(selector => selector({ layout: null })),
}))

vi.mock('@/shared/stores/playbackStore', () => ({
  usePlaybackStore: vi.fn(selector => selector({ fps: 25 })),
}))

const stableComputeTimeRanges = () => null
const stableResetFilters = () => {}
vi.mock('../hooks/useAnnotationTimeFilter', () => ({
  useAnnotationTimeFilter: () => ({
    categoryFilter: 'all',
    subcategoryFilter: 'all',
    labelFilter: 'all',
    setCategoryFilter: vi.fn(),
    setSubcategoryFilter: vi.fn(),
    setLabelFilter: vi.fn(),
    categories: [],
    subcategories: [],
    labels: [],
    computeTimeRanges: stableComputeTimeRanges,
    resetFilters: stableResetFilters,
  }),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    computePhysicalMetrics: (...args: unknown[]) =>
      mockComputePhysicalMetrics(...args),
    computeTeamDistanceTimeline: (...args: unknown[]) =>
      mockComputeTeamDistanceTimeline(...args),
  },
}))

// Mock recharts to avoid canvas issues in JSDOM
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="responsive-container">{children}</div>
  ),
  BarChart: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="bar-chart">{children}</div>
  ),
  LineChart: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="line-chart">{children}</div>
  ),
  Bar: () => <div data-testid="bar" />,
  Line: () => <div data-testid="line" />,
  XAxis: () => <div />,
  YAxis: () => <div />,
  CartesianGrid: () => <div />,
  Tooltip: () => <div />,
  Legend: () => <div />,
  ReferenceLine: () => <div data-testid="reference-line" />,
  Cell: () => <div />,
}))

describe('PhysicalMetricsDialog', () => {
  beforeEach(() => {
    mockComputePhysicalMetrics.mockClear()
    mockComputeTeamDistanceTimeline.mockClear()
  })

  it('renders title when open', async () => {
    // Wrap render in act so the dialog's mount-time async fetch effect can
    // resolve before the test ends — otherwise its trailing setState fires
    // outside act and produces noise in stderr.
    await act(async () => {
      render(<PhysicalMetricsDialog open={true} onOpenChange={vi.fn()} />)
    })
    expect(screen.getByText('Physical Metrics')).toBeInTheDocument()
  })

  it('shows empty state when no tracking data', async () => {
    // Override the mock for this test
    const { useTrackingStore } = await import('@/shared/stores/trackingStore')
    vi.mocked(useTrackingStore).mockImplementation((selector: any) =>
      selector({ hasData: false, syncOffset: 0, driftRate: 1.0 })
    )

    render(<PhysicalMetricsDialog open={true} onOpenChange={vi.fn()} />)
    expect(
      screen.getByText('Import tracking data to compute physical metrics.')
    ).toBeInTheDocument()

    // Restore
    vi.mocked(useTrackingStore).mockImplementation((selector: any) =>
      selector({ hasData: true, syncOffset: 0, driftRate: 1.0 })
    )
  })

  it('calls both compute commands on open', async () => {
    render(<PhysicalMetricsDialog open={true} onOpenChange={vi.fn()} />)
    await waitFor(() => {
      expect(mockComputePhysicalMetrics).toHaveBeenCalledWith(
        mockProject.id,
        null
      )
      expect(mockComputeTeamDistanceTimeline).toHaveBeenCalledWith(
        mockProject.id
      )
    })
  })

  it('renders summary table with player metrics', async () => {
    render(<PhysicalMetricsDialog open={true} onOpenChange={vi.fn()} />)
    await waitFor(
      () => {
        expect(screen.getByText('Player1')).toBeInTheDocument()
        expect(screen.getByText('Player2')).toBeInTheDocument()
      },
      { timeout: 3000 }
    )

    // Check metric values (toFixed(2))
    expect(screen.getByText('10.50')).toBeInTheDocument()
    expect(screen.getByText('9.80')).toBeInTheDocument()
  })

  it('sorts a numeric column ascending and then descending', async () => {
    const user = userEvent.setup()
    render(<PhysicalMetricsDialog open={true} onOpenChange={vi.fn()} />)

    await screen.findByText('Player1')
    const table = screen.getByRole('table')
    const totalSortButton = screen.getByRole('button', {
      name: 'Sort by Total',
    })

    await user.click(totalSortButton)
    let dataRows = within(table).getAllByRole('row').slice(1)
    expect(within(dataRows[0]!).getByText('Player2')).toBeInTheDocument()
    expect(totalSortButton.closest('th')).toHaveAttribute(
      'aria-sort',
      'ascending'
    )

    await user.click(totalSortButton)
    dataRows = within(table).getAllByRole('row').slice(1)
    expect(within(dataRows[0]!).getByText('Player1')).toBeInTheDocument()
    expect(totalSortButton.closest('th')).toHaveAttribute(
      'aria-sort',
      'descending'
    )
  })

  it('activates a newly selected text column in ascending order', async () => {
    const user = userEvent.setup()
    render(<PhysicalMetricsDialog open={true} onOpenChange={vi.fn()} />)

    await screen.findByText('Player1')
    const table = screen.getByRole('table')
    const teamSortButton = screen.getByRole('button', {
      name: 'Sort by Team',
    })
    const playerSortButton = screen.getByRole('button', {
      name: 'Sort by Player',
    })

    await user.click(teamSortButton)
    let dataRows = within(table).getAllByRole('row').slice(1)
    expect(within(dataRows[0]!).getByText('Player2')).toBeInTheDocument()

    await user.click(playerSortButton)

    dataRows = within(table).getAllByRole('row').slice(1)
    expect(within(dataRows[0]!).getByText('Player1')).toBeInTheDocument()
    expect(playerSortButton.closest('th')).toHaveAttribute(
      'aria-sort',
      'ascending'
    )
    expect(teamSortButton.closest('th')).toHaveAttribute('aria-sort', 'none')
  })

  it('renders explanations for all five speed zones', async () => {
    render(<PhysicalMetricsDialog open={true} onOpenChange={vi.fn()} />)

    await screen.findByText('Player1')
    const definitions = screen.getByLabelText('Speed zone definitions')

    expect(within(definitions).getByText('Walk: 0–7 km/h')).toBeInTheDocument()
    expect(within(definitions).getByText('Jog: 7–14 km/h')).toBeInTheDocument()
    expect(within(definitions).getByText('Run: 14–20 km/h')).toBeInTheDocument()
    expect(within(definitions).getByText('HSR: 20–25 km/h')).toBeInTheDocument()
    expect(
      within(definitions).getByText('Sprint: above 25 km/h')
    ).toBeInTheDocument()
  })

  it('renders line chart for all players view', async () => {
    render(<PhysicalMetricsDialog open={true} onOpenChange={vi.fn()} />)
    await waitFor(
      () => {
        expect(screen.getByTestId('line-chart')).toBeInTheDocument()
      },
      { timeout: 3000 }
    )
  })
})

describe('Metric result ownership', () => {
  beforeEach(() => {
    mockComputePhysicalMetrics
      .mockReset()
      .mockResolvedValue({ status: 'ok', data: mockMetrics })
    mockComputeTeamDistanceTimeline
      .mockReset()
      .mockResolvedValue({ status: 'ok', data: mockTimeline })
  })

  it('keeps the new result when a request from a previous opening completes last', async () => {
    let resolveOld!: (value: unknown) => void
    mockComputePhysicalMetrics.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          resolveOld = resolve
        })
    )
    const { rerender } = render(
      <PhysicalMetricsDialog open onOpenChange={vi.fn()} />
    )
    await waitFor(() =>
      expect(mockComputePhysicalMetrics).toHaveBeenCalledTimes(1)
    )
    rerender(<PhysicalMetricsDialog open={false} onOpenChange={vi.fn()} />)
    rerender(<PhysicalMetricsDialog open onOpenChange={vi.fn()} />)
    await screen.findByText('Player1')
    await act(async () =>
      resolveOld({
        status: 'ok',
        data: [{ ...mockMetrics[0], playerId: 'Stale player' }],
      })
    )
    expect(screen.queryByText('Stale player')).not.toBeInTheDocument()
    expect(screen.getByText('Player1')).toBeInTheDocument()
  })

  it('reports a timeline error and does not reuse an earlier curve', async () => {
    const { rerender } = render(
      <PhysicalMetricsDialog open onOpenChange={vi.fn()} />
    )
    await screen.findByTestId('line-chart')
    rerender(<PhysicalMetricsDialog open={false} onOpenChange={vi.fn()} />)
    mockComputeTeamDistanceTimeline.mockResolvedValueOnce({
      status: 'error',
      error: { message: 'Timeline unavailable' },
    })
    rerender(<PhysicalMetricsDialog open onOpenChange={vi.fn()} />)
    await screen.findByText('Timeline unavailable')
    expect(screen.queryByTestId('line-chart')).not.toBeInTheDocument()
  })

  it('does not include unknown players in the away filter', async () => {
    const user = userEvent.setup()
    mockComputePhysicalMetrics.mockResolvedValue({
      status: 'ok',
      data: [
        mockMetrics[0],
        { ...mockMetrics[1], side: null, teamId: 'Unassigned' },
      ],
    })
    render(<PhysicalMetricsDialog open onOpenChange={vi.fn()} />)
    await screen.findByText('Player2')
    expect(screen.getByTitle('Unassigned')).toHaveStyle({
      background: '#71717A',
    })
    await user.click(screen.getAllByRole('combobox')[0]!)
    await user.click(
      screen.getByRole('option', { name: 'analysis.heatmap.awayPlayer' })
    )
    expect(screen.queryByText('Player2')).not.toBeInTheDocument()
    expect(screen.getByText('No matching players')).toBeInTheDocument()
  })
})
