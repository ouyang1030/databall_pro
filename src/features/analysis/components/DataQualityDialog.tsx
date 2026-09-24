import { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AdaptiveDialogContent } from '@/shared/components/AdaptiveDialog'
import { commands } from '@/lib/bindings'
import type { TrackingQcReport } from '@/lib/bindings'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import {
  AlertCircle,
  Loader2,
  ClipboardCheck,
  CheckCircle2,
} from 'lucide-react'
import {
  formatProviderKind,
  providerPlayerLabel,
  providerWarningLabel,
} from '../utils/providerLabels'

interface DataQualityDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

// Expected metric pitch half-extents (m) for a centre-origin coordinate system.
// Used only as a soft sanity hint, never to reject data.
const EXPECTED_HALF_X = 52.5
const EXPECTED_HALF_Y = 34

export function DataQualityDialog({
  open,
  onOpenChange,
}: DataQualityDialogProps) {
  const { t } = useTranslation()
  const currentProject = useProjectStore(state => state.currentProject)
  const hasData = useTrackingStore(state => state.hasData)
  const providerDiagnostics = useTrackingStore(
    state => state.providerImportDiagnostics
  )
  const providerAnalysis = useTrackingStore(state => state.providerAnalysis)

  const warnings = providerDiagnostics
    ? [
        ...providerDiagnostics.warnings,
        ...(providerDiagnostics.quality?.warnings ?? []).map(warning =>
          providerWarningLabel(warning, t)
        ),
      ]
    : []

  const [report, setReport] = useState<TrackingQcReport | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open || !currentProject || !hasData) return
    let cancelled = false

    const run = async () => {
      setIsLoading(true)
      setError(null)
      try {
        const result = await commands.computeTrackingQc(currentProject.id)
        if (cancelled) return
        if (result.status === 'ok') {
          setReport(result.data)
        } else {
          setError(result.error.message)
        }
      } catch (e) {
        if (!cancelled) setError(String(e))
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }

    run()
    return () => {
      cancelled = true
    }
  }, [open, currentProject, hasData])

  // Reset on close so a re-open recomputes fresh.
  useEffect(() => {
    if (!open) setReport(null)
  }, [open])

  const tt = (key: string, defaultValue: string) =>
    t(`analysis.dataQuality.${key}`, { defaultValue })

  // Coordinate-range sanity: warn if the extent looks normalized (|max| < 2,
  // likely 0–1 or −1–1 data) or much larger than a metric pitch.
  const rangeLooksSuspicious = (r: TrackingQcReport): boolean => {
    const spanX = r.maxX - r.minX
    const spanY = r.maxY - r.minY
    const tooSmall = spanX < 4 && spanY < 4
    const tooBig =
      Math.abs(r.minX) > EXPECTED_HALF_X * 2 ||
      Math.abs(r.maxX) > EXPECTED_HALF_X * 2 ||
      Math.abs(r.minY) > EXPECTED_HALF_Y * 2 ||
      Math.abs(r.maxY) > EXPECTED_HALF_Y * 2
    return tooSmall || tooBig
  }

  const fmt = (n: number, d = 1) => n.toFixed(d)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={820}
        header={
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5" />
              {tt('title', 'Import Data Quality')}
            </DialogTitle>
            <DialogDescription>
              {tt(
                'description',
                'Sanity-check tracking data before trusting derived metrics.'
              )}
            </DialogDescription>
          </DialogHeader>
        }
      >
        {!hasData ? (
          <div className="flex items-center gap-2 text-muted-foreground py-8 justify-center">
            <AlertCircle className="h-5 w-5" />
            <span>{tt('noData', 'No tracking data imported.')}</span>
          </div>
        ) : (
          <div className="grid gap-4 py-2">
            {isLoading && (
              <div className="flex items-center justify-center py-8 text-muted-foreground">
                <Loader2 className="h-5 w-5 animate-spin me-2" />
                {tt('loading', 'Analyzing tracking data…')}
              </div>
            )}

            {error && (
              <div className="bg-red-900/20 text-red-400 p-3 rounded-md flex items-center gap-2 text-sm">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {error}
              </div>
            )}

            {!isLoading && !error && report && (
              <>
                {providerDiagnostics && (
                  <section className="grid gap-3 rounded-lg border border-border bg-panel/50 p-3">
                    <div>
                      <div className="text-sm font-medium text-foreground">
                        {tt('providerTitle', 'Provider import diagnostics')}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {t('analysis.dataQuality.providerDataset', {
                          datasetId: providerDiagnostics.datasetId,
                          kind: formatProviderKind(
                            providerDiagnostics.kind,
                            providerDiagnostics.databallpyEventCount > 0
                              ? 'databallpy'
                              : null
                          ),
                          defaultValue: 'Dataset {{datasetId}} · {{kind}}',
                        })}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <StatCard
                        label={tt('rawEvents', 'Raw events')}
                        value={
                          providerDiagnostics.kind === 'canonical_csv'
                            ? '—'
                            : providerDiagnostics.rawEventCount.toLocaleString()
                        }
                      />
                      <StatCard
                        label={tt('canonicalEvents', 'Canonical events')}
                        value={
                          providerDiagnostics.kind === 'canonical_csv'
                            ? '—'
                            : providerDiagnostics.canonicalEventCount.toLocaleString()
                        }
                      />
                      <StatCard
                        label={tt('synchronizedEvents', 'Synchronized')}
                        value={
                          providerDiagnostics.kind === 'canonical_csv'
                            ? (
                                providerDiagnostics.databallpyEventCount ||
                                providerDiagnostics.synchronizedEventCount ||
                                providerDiagnostics.canonicalEventCount
                              ).toLocaleString()
                            : providerDiagnostics.synchronizedEventCount.toLocaleString()
                        }
                        warn={
                          providerDiagnostics.kind !== 'canonical_csv' &&
                          providerDiagnostics.canonicalEventCount > 0 &&
                          providerDiagnostics.synchronizedEventCount === 0
                        }
                      />
                      <StatCard
                        label={tt('ballFrames', 'Ball frames')}
                        value={providerDiagnostics.ballFrameCount.toLocaleString()}
                        warn={providerDiagnostics.ballFrameCount === 0}
                      />
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {Object.entries(
                        providerDiagnostics.canonicalEventCounts
                      ).map(([eventType, count]) => (
                        <StatCard
                          key={eventType}
                          label={eventType}
                          value={(count ?? 0).toLocaleString()}
                        />
                      ))}
                    </div>

                    {providerDiagnostics.quality && (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <StatCard
                          label={tt('ballMissingAlive', 'Ball missing (alive)')}
                          value={`${fmt(
                            providerDiagnostics.quality.ballMissingPctAlive,
                            2
                          )}%`}
                          warn={
                            providerDiagnostics.quality.ballMissingPctAlive > 1
                          }
                        />
                        <StatCard
                          label={tt('invalidBallSpeed', 'Invalid ball speed')}
                          value={`${fmt(
                            providerDiagnostics.quality
                              .ballSpeedInvalidPctAlive,
                            2
                          )}%`}
                          warn={
                            providerDiagnostics.quality
                              .ballSpeedInvalidPctAlive > 1
                          }
                        />
                        <StatCard
                          label={tt(
                            'playerSpeedWarnings',
                            'Player speed flags'
                          )}
                          value={providerDiagnostics.quality.playersOverSpeedThreshold.toLocaleString()}
                          warn={
                            providerDiagnostics.quality
                              .playersOverSpeedThreshold > 0
                          }
                        />
                        <StatCard
                          label={tt('syncGate', 'Default sync')}
                          value={
                            providerDiagnostics.quality.synchronizationAllowed
                              ? tt('allowed', 'Allowed')
                              : tt('blocked', 'Blocked by QC')
                          }
                          warn={
                            !providerDiagnostics.quality.synchronizationAllowed
                          }
                        />
                      </div>
                    )}

                    {providerDiagnostics.unmappedEventTypes.length > 0 && (
                      <div className="rounded-md border border-amber-800/60 bg-amber-900/20 p-2 text-xs text-amber-300">
                        <span className="font-medium">
                          {tt('unmappedEvents', 'Unmapped provider labels')}:
                        </span>{' '}
                        {providerDiagnostics.unmappedEventTypes.join(', ')}
                      </div>
                    )}

                    {warnings.length > 0 && (
                      <ul className="grid gap-1 text-xs text-amber-300">
                        {warnings.map((warning, index) => (
                          <li
                            key={`${index}-${warning}`}
                            className="flex items-start gap-1.5"
                          >
                            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                            <span>{warning}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                )}

                {/* Overview cards */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <StatCard
                    label={tt('frames', 'Frames')}
                    value={report.totalFrames.toLocaleString()}
                  />
                  <StatCard
                    label={tt('players', 'Players')}
                    value={String(report.numPlayers)}
                  />
                  <StatCard
                    label={tt('duration', 'Duration')}
                    value={`${fmt(report.durationSec / 60, 1)} min`}
                  />
                  <StatCard
                    label={tt('nominalHz', 'Sampling')}
                    value={`${fmt(report.nominalHz, 1)} Hz`}
                  />
                </div>

                {/* QC flags */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <FlagCard
                    label={tt('outOfOrder', 'Out-of-order')}
                    count={report.outOfOrderFrames}
                  />
                  <FlagCard
                    label={tt('duplicates', 'Duplicate ts')}
                    count={report.duplicateTimestamps}
                  />
                  <FlagCard
                    label={tt('gaps', 'Gaps')}
                    count={report.gapCount}
                  />
                  <StatCard
                    label={tt('largestGap', 'Largest gap')}
                    value={`${fmt(report.largestGapSec, 2)} s`}
                    warn={report.largestGapSec > 1}
                  />
                </div>

                {/* Coordinate range */}
                <div
                  className={`p-3 rounded-lg border text-xs ${
                    rangeLooksSuspicious(report)
                      ? 'bg-amber-900/20 border-amber-800/60 text-amber-300'
                      : 'bg-panel/50 border-border text-foreground'
                  }`}
                >
                  <div className="font-medium mb-1 flex items-center gap-1.5">
                    {rangeLooksSuspicious(report) ? (
                      <AlertCircle className="h-3.5 w-3.5" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5 text-green-500" />
                    )}
                    {tt('coordRange', 'Coordinate range')}
                  </div>
                  <div className="font-mono">
                    X [{fmt(report.minX)}, {fmt(report.maxX)}] &nbsp; Y [
                    {fmt(report.minY)}, {fmt(report.maxY)}] m
                  </div>
                  <div className="text-foreground-subtle mt-1">
                    {tt(
                      'coordHint',
                      'Expected ≈ X [-52.5, 52.5], Y [-34, 34] for a centre-origin metric pitch.'
                    )}
                  </div>
                </div>

                {/* Per-player table */}
                <div className="max-h-[min(50dvh,32rem)] overflow-auto overscroll-contain">
                  <table className="w-full min-w-[600px] text-xs text-center border-collapse">
                    <thead className="sticky top-0">
                      <tr>
                        <th className="p-1.5 border border-divider-strong bg-panel-raised text-muted-foreground text-start">
                          {tt('player', 'Player')}
                        </th>
                        <th className="p-1.5 border border-divider-strong bg-panel-raised text-muted-foreground">
                          {tt('framesPresent', 'Frames')}
                        </th>
                        <th className="p-1.5 border border-divider-strong bg-panel-raised text-muted-foreground">
                          {tt('coverage', 'Coverage')}
                        </th>
                        <th className="p-1.5 border border-divider-strong bg-panel-raised text-muted-foreground">
                          {tt('effectiveHz', 'Eff. Hz')}
                        </th>
                        <th className="p-1.5 border border-divider-strong bg-panel-raised text-muted-foreground">
                          X
                        </th>
                        <th className="p-1.5 border border-divider-strong bg-panel-raised text-muted-foreground">
                          Y
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.players.map(p => {
                        const lowCoverage = p.coveragePct < 90
                        return (
                          <tr key={`${p.teamId}-${p.playerId}`}>
                            <td className="p-1.5 border border-divider-strong text-foreground text-start font-medium">
                              {providerPlayerLabel(
                                providerAnalysis,
                                p.playerId
                              )}
                            </td>
                            <td className="p-1.5 border border-divider-strong text-foreground font-mono">
                              {p.framesPresent.toLocaleString()}
                            </td>
                            <td
                              className={`p-1.5 border border-divider-strong font-mono ${
                                lowCoverage
                                  ? 'text-amber-400'
                                  : 'text-foreground'
                              }`}
                            >
                              {fmt(p.coveragePct, 0)}%
                            </td>
                            <td className="p-1.5 border border-divider-strong text-foreground font-mono">
                              {fmt(p.effectiveHz, 1)}
                            </td>
                            <td className="p-1.5 border border-divider-strong text-muted-foreground font-mono">
                              [{fmt(p.minX, 0)}, {fmt(p.maxX, 0)}]
                            </td>
                            <td className="p-1.5 border border-divider-strong text-muted-foreground font-mono">
                              [{fmt(p.minY, 0)}, {fmt(p.maxY, 0)}]
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        )}
      </AdaptiveDialogContent>
    </Dialog>
  )
}

function StatCard({
  label,
  value,
  warn = false,
}: {
  label: string
  value: string
  warn?: boolean
}) {
  return (
    <div
      className={`p-2.5 rounded-lg border ${
        warn
          ? 'bg-amber-900/20 border-amber-800/60'
          : 'bg-panel/50 border-border'
      }`}
    >
      <div className="text-[10px] uppercase tracking-wide text-foreground-subtle">
        {label}
      </div>
      <div
        className={`text-sm font-semibold font-mono ${
          warn ? 'text-amber-300' : 'text-foreground'
        }`}
      >
        {value}
      </div>
    </div>
  )
}

function FlagCard({ label, count }: { label: string; count: number }) {
  const ok = count === 0
  return (
    <div
      className={`p-2.5 rounded-lg border flex items-center justify-between ${
        ok ? 'bg-panel/50 border-border' : 'bg-amber-900/20 border-amber-800/60'
      }`}
    >
      <div className="text-[10px] uppercase tracking-wide text-foreground-subtle">
        {label}
      </div>
      <div
        className={`text-sm font-semibold font-mono flex items-center gap-1 ${
          ok ? 'text-green-500' : 'text-amber-300'
        }`}
      >
        {ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : count.toLocaleString()}
      </div>
    </div>
  )
}
