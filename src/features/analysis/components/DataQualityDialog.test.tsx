import { render, screen } from '@/test/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DataQualityDialog } from './DataQualityDialog'

const computeTrackingQc = vi.fn()
const currentProject = { id: 'project' }

vi.mock('@/lib/bindings', () => ({
  commands: {
    computeTrackingQc: (...args: unknown[]) => computeTrackingQc(...args),
  },
}))

vi.mock('@/shared/stores/projectStore', () => ({
  useProjectStore: vi.fn(selector => selector({ currentProject })),
}))

vi.mock('@/shared/stores/trackingStore', () => ({
  useTrackingStore: vi.fn(selector =>
    selector({
      hasData: true,
      providerImportDiagnostics: {
        datasetId: 'dataset-1',
        kind: 'opta_f24_tracab_25',
        rawEventCount: 12,
        canonicalEventCount: 9,
        databallpyEventCount: 7,
        canonicalEventCounts: { pass: 5, recovery: 2 },
        synchronizedEventCount: 7,
        averageSyncConfidence: 0.96,
        frameCount: 100,
        playerRowCount: 2200,
        ballFrameCount: 98,
        quality: {
          thresholdsVersion: 'databallpy-0.7.3-qc-v1',
          evaluatedFrameCount: 100,
          evaluatedAliveFrameCount: 90,
          ballMissingPctAlive: 1.25,
          longestBallMissingSecAlive: 0.2,
          ballSpeedInvalidPctAlive: 0,
          longestBallSpeedInvalidSecAlive: 0,
          playersOverSpeedThreshold: 1,
          playersWithLongTrackingGap: 0,
          longestPlayerTrackingGapSec: 0,
          aliveHomeUnderSevenSec: 0,
          aliveAwayUnderSevenSec: 0,
          aliveBallMissingSec: 0.2,
          kickoffPeriodsChecked: 2,
          kickoffPeriodsNearCenter: 2,
          synchronizationAllowed: true,
          warnings: [{ code: 'ballMissing', params: { value: '1.25' } }],
        },
        unmappedEventTypes: ['foul'],
        warnings: ['Ball coverage warning'],
      },
    })
  ),
}))

describe('DataQualityDialog provider diagnostics', () => {
  beforeEach(() => {
    computeTrackingQc.mockResolvedValue({
      status: 'ok',
      data: {
        totalFrames: 100,
        totalPlayerRows: 2200,
        numPlayers: 22,
        durationSec: 4,
        nominalHz: 25,
        medianDtMs: 40,
        outOfOrderFrames: 0,
        duplicateTimestamps: 0,
        gapCount: 0,
        largestGapSec: 0.04,
        minX: -52,
        maxX: 52,
        minY: -34,
        maxY: 34,
        players: [],
      },
    })
  })

  it('surfaces import counts, QC gate, unmapped labels and warnings', async () => {
    render(<DataQualityDialog open onOpenChange={vi.fn()} />)

    expect(
      await screen.findByText('Provider import diagnostics')
    ).toBeInTheDocument()
    expect(screen.getByText('dataset-1', { exact: false })).toBeInTheDocument()
    // Databallpy-type events do not make a native bundle a databallpy CSV.
    expect(
      screen.getByText('Dataset dataset-1 · opta_f24_tracab')
    ).toBeInTheDocument()
    expect(screen.getByText('foul')).toBeInTheDocument()
    expect(screen.getByText('Ball coverage warning')).toBeInTheDocument()
    expect(
      screen.getByText(
        'Ball positions missing in 1.25% of live frames (threshold: 1%).'
      )
    ).toBeInTheDocument()
    expect(screen.getByText('Allowed')).toBeInTheDocument()
    expect(computeTrackingQc).toHaveBeenCalledWith('project')
  })
})
