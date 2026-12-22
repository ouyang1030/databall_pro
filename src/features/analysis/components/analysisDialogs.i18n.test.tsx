import { act, cleanup, render, screen } from '@testing-library/react'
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

vi.mock('@/lib/tauri-bindings', () => import('@/lib/bindings'))

const player = { playerId: '1', teamId: '20', side: 'home' } as const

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
    trackedPlayers: [player],
    providerAnalysis: {
      ...mockAnalysis,
      players: [{ ...player, name: 'Ana', jersey: 1 }],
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

it.each(availableLanguages)(
  'has every string, in names alone, in %s',
  async language => {
    await i18n.changeLanguage(language)
    for (const Dialog of Object.values(dialogs)) {
      render(<Dialog open onOpenChange={vi.fn()} />)
      await act(async () => {})
      const html = screen.getByRole('dialog').outerHTML
      expect(html).not.toMatch(/\b(analysis|timeline|annotation)\.\w|\{\{/)
      // Parts of a line are not joined by a dot.
      expect(html).not.toContain('·')
      cleanup()
    }
  }
)
