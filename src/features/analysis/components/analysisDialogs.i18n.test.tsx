import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import i18n, { availableLanguages } from '@/i18n/config'
import { NO_FILTER } from '@/features/timeline/utils/timelineFilter'
import { commands } from '@/lib/tauri-bindings'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { mockAnalysis, mockAnnotation, mockProject } from '@/test/mocks'
import { DescriptiveStatsDialog } from './DescriptiveStatsDialog'
import { EventDistributionDialog } from './EventDistributionDialog'
import { PhysicalMetricsDialog } from './PhysicalMetricsDialog'
import { PlayerHeatmapDialog } from './PlayerHeatmapDialog'
import { ZoneTimeline } from './ZoneTimeline'

vi.mock('@/lib/tauri-bindings', () => import('@/lib/bindings'))

const player = { playerId: '1', teamId: '20', side: 'home' } as const
const peer = { ...player, playerId: '2' }

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(commands, 'loadPlayerTrack').mockResolvedValue({
    status: 'ok',
    data: [],
  })
  vi.spyOn(commands, 'computePhysicalMetrics').mockResolvedValue({
    status: 'ok',
    data: [
      {
        ...player,
        totalDistanceKm: 1,
        walkDistanceKm: 1,
        jogDistanceKm: 0,
        runDistanceKm: 0,
        hsrDistanceKm: 0,
        sprintDistanceKm: 0,
        maxSpeed: 1,
        avgSpeed: 1,
      },
    ],
  })
  useProjectStore.setState({ currentProject: mockProject })
  useAnnotationStore.setState({ annotations: [mockAnnotation] })
  useTrackingStore.setState({
    hasData: true,
    trackedPlayers: [player, peer],
    extent: { startTimestamp: 0, endTimestamp: 6000, frameCount: 60000 },
    providerAnalysis: {
      ...mockAnalysis,
      periodStarts: [
        [1, 0],
        [2, 3000],
      ],
      periodEnds: [3000, 6000],
      players: [
        { ...player, name: 'Ana', jersey: 1 },
        { ...peer, name: 'Bea', jersey: 2 },
      ],
    },
  })
  useUIStore.getState().setTimelineFilter(mockProject.id, {
    ...NO_FILTER,
    team: 'home',
    codes: [{ source: null, path: [mockAnnotation.category] }],
  })
})
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  useUIStore.setState({ timelineFilters: {} })
  useProjectStore.setState(useProjectStore.getInitialState())
  useAnnotationStore.setState(useAnnotationStore.getInitialState())
  useTrackingStore.setState(useTrackingStore.getInitialState())
  await i18n.changeLanguage('en')
})

const dialogs = {
  DescriptiveStatsDialog,
  EventDistributionDialog,
  PhysicalMetricsDialog,
  PlayerHeatmapDialog,
}

/** Also what a dialog has opened, which is beside it. */
const expectStrings = () => {
  const html = document.body.outerHTML
  expect(html).not.toMatch(/\b(analysis|timeline|annotation)\.\w|\{\{/)
  // Parts of a line are not joined by a dot.
  expect(html).not.toContain('·')
}

it.each(availableLanguages)(
  'has every string, in names alone, in %s',
  async language => {
    await i18n.changeLanguage(language)
    for (const Dialog of Object.values(dialogs)) {
      render(<Dialog open onOpenChange={vi.fn()} />)
      await act(async () => {})
      expect(screen.getByRole('dialog')).toBeVisible()
      expectStrings()
      cleanup()
    }
  }
)

it.each(availableLanguages)(
  'has every string of the passages in %s',
  async language => {
    const passage = { startMs: 0, metres: 200, fastMetres: 60 }
    vi.spyOn(commands, 'computePeakPassages').mockResolvedValue({
      status: 'ok',
      data: [
        {
          ...player,
          lengths: [
            { minutes: 1, distance: passage, fast: passage },
            { minutes: 3, distance: null, fast: null },
          ],
        },
      ],
    })
    await i18n.changeLanguage(language)
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    render(<PhysicalMetricsDialog open onOpenChange={vi.fn()} />)
    await user.click(
      screen.getByRole('radio', { name: i18n.t('analysis.metrics.passages') })
    )
    await user.click(await screen.findByRole('button', { name: '200.0' }))
    expectStrings()
    await user.click(
      screen.getByRole('checkbox', {
        name: i18n.t('analysis.explorer.annotated'),
      })
    )
    expect(
      screen.getByText(i18n.t('analysis.metrics.continuousOnly'))
    ).toBeVisible()
    expectStrings()
  }
)

it.each(availableLanguages)(
  'has every string of the speed zones over time in %s',
  async language => {
    await i18n.changeLanguage(language)
    render(
      <ZoneTimeline name="Ana" unit="metres" onUnit={vi.fn()} stretches={[]} />
    )
    for (const key of ['unit.metres', 'unit.shares'])
      expect(
        screen.getByRole('radio', { name: i18n.t(`analysis.metrics.${key}`) })
      ).toBeVisible()
    expect(
      screen.getByText(i18n.t('analysis.metrics.tooShort', { n: 5 }))
    ).toBeVisible()
    expectStrings()
  }
)

it.each(availableLanguages)(
  'has every string of both comparisons in %s',
  async language => {
    vi.spyOn(commands, 'analyzePlayer').mockImplementation(
      async (_, request) => ({
        status: 'ok',
        data: {
          datasetId: 'd',
          hz: 25,
          needsConfirmation: false,
          rejectedPeriods: [2],
          rows: request.scopes.map(() => ({
            seconds: 60,
            metres: 100,
            fastMetres: 10,
            accelerationSeconds: 60,
            turnSeconds: 0,
            rejectedSeconds: 1,
            actions: [],
            clips: [],
            grid: Array<number>(210 * 136).fill(60 / (210 * 136)),
            regionSeconds: 30,
            eachRegionSeconds: [30],
            outsideSeconds: 1,
          })),
        },
      })
    )
    await i18n.changeLanguage(language)
    const startsWith = (key: string) => (name: string) =>
      name.startsWith(i18n.t(key))
    const press = async (role: string, key: string) =>
      user.click(await screen.findByRole(role, { name: startsWith(key) }))
    const user = userEvent.setup({ pointerEventsCheck: 0 })
    for (const Dialog of [PhysicalMetricsDialog, PlayerHeatmapDialog]) {
      render(<Dialog open onOpenChange={vi.fn()} />)
      await act(async () => {})
      if (Dialog === PhysicalMetricsDialog)
        await user.click(screen.getByRole('button', { name: 'Ana' }))

      await press('radio', 'analysis.compare.players')
      expectStrings()
      await user.click(screen.getByRole('option', { name: /Bea/ }))
      await act(async () => {})
      expectStrings()

      await press('radio', 'analysis.compare.periods')
      await act(async () => {})
      expectStrings()
      await press('button', 'analysis.compare.with')
      expect(
        screen.getByRole('option', {
          name: startsWith('analysis.compare.unlimited'),
        })
      ).toBeVisible()
      expectStrings()
      cleanup()
    }
  }
)
