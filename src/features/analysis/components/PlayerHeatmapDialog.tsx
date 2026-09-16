/**
 * PlayerHeatmapDialog — KDE heatmap of a selected player's positions on a football pitch.
 *
 * Features:
 *  - Player selector (grouped by Home / Away)
 *  - Bandwidth slider for KDE smoothing
 *  - Category / Subcategory / Label annotation filters
 *  - Fixed-DPI canvas for crisp PNG export (right-click → copy / save)
 *  - Direction arrow indicating attack direction
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AdaptiveDialogContent } from '@/shared/components/AdaptiveDialog'
import { Label } from '@/components/ui/label'
import { Slider } from '@/components/ui/slider'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { commands, type TrackedPlayerPoint } from '@/shared/types'
import type { TeamSide } from '@/shared/types/tracking'
import { AlertCircle, Flame, Copy, Download } from 'lucide-react'
import { computeKDE } from '../utils/kde'
import { toast } from 'sonner'
import { logger } from '@/lib/logger'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useAnnotationTimeFilter } from '../hooks/useAnnotationTimeFilter'
import { AnnotationFilterSelects } from './AnnotationFilterSelects'
import { Image } from '@tauri-apps/api/image'
import { writeImage } from '@tauri-apps/plugin-clipboard-manager'
import { save } from '@tauri-apps/plugin-dialog'
import { mkdir, writeFile } from '@tauri-apps/plugin-fs'
import { providerPlayerLabel, providerTeamLabel } from '../utils/providerLabels'

// ─── Constants ───────────────────────────────────────────────────────────────

const PITCH_W = 105 // metres
const PITCH_H = 68 // metres
const PADDING = 40 // canvas pixels around pitch
const ARROW_H = 24 // height reserved for direction line below pitch
const CANVAS_PITCH_W = 840 // pitch area in canvas pixels (8px/m)
const CANVAS_PITCH_H = 544 // pitch area in canvas pixels (8px/m)
const DEFAULT_DPR = 2 // fallback device pixel ratio

const CANVAS_W = CANVAS_PITCH_W + 2 * PADDING
const CANVAS_H = CANVAS_PITCH_H + 2 * PADDING + ARROW_H

/** Stable empty track so an unloaded selection keeps a constant identity. */
const EMPTY_TRACK: TrackedPlayerPoint[] = []

const KDE_GRID_W = 210 // density grid resolution
const KDE_GRID_H = 136
/** How long the bandwidth slider must settle before the heatmap re-renders. */
const BANDWIDTH_DEBOUNCE_MS = 80

interface PlayerHeatmapDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

// ─── Component ───────────────────────────────────────────────────────────────

export function PlayerHeatmapDialog({
  open,
  onOpenChange,
}: PlayerHeatmapDialogProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  const { t } = useTranslation()

  // Store data. Positions come from the database rather than resident frames,
  // so a heatmap does not require the whole match in the webview.
  const trackedPlayers = useTrackingStore(state => state.trackedPlayers)
  const hasData = useTrackingStore(state => state.hasData)
  const providerAnalysis = useTrackingStore(state => state.providerAnalysis)

  // UI state
  const [selectedPlayer, setSelectedPlayer] = useState<string>('none')
  const [bandwidth, setBandwidth] = useState<number>(3)
  // The slider's value drives the label immediately; the estimate follows it
  // one debounce interval later. Dragging emits a value per pointer move, and
  // even the separable KDE plus the canvas repaint is more work than a drag
  // should schedule per frame — this collapses a drag into a single redraw
  // once the pointer settles.
  const [renderBandwidth, setRenderBandwidth] = useState<number>(3)

  useEffect(() => {
    if (renderBandwidth === bandwidth) return
    const timer = setTimeout(
      () => setRenderBandwidth(bandwidth),
      BANDWIDTH_DEBOUNCE_MS
    )
    return () => clearTimeout(timer)
  }, [bandwidth, renderBandwidth])
  // Keyed by selection so switching player derives an empty track during
  // render instead of clearing state from inside the effect.
  const [trackCache, setTrackCache] = useState<{
    key: string
    points: TrackedPlayerPoint[]
  }>({ key: 'none', points: [] })
  const playerTrack =
    trackCache.key === selectedPlayer ? trackCache.points : EMPTY_TRACK
  const isTrackLoading =
    selectedPlayer !== 'none' && trackCache.key !== selectedPlayer
  const annotationFilter = useAnnotationTimeFilter()

  // Load the selected player's whole track once; annotation filtering then
  // happens on the points instead of on resident frames.
  useEffect(() => {
    if (!open || selectedPlayer === 'none') return
    const projectId = useProjectStore.getState().currentProject?.id
    if (!projectId) return
    const [teamId, playerId] = selectedPlayer.split('__')
    if (!teamId || !playerId) return
    let cancelled = false
    void commands
      .loadPlayerTrack(projectId, teamId, playerId)
      .then(result => {
        if (cancelled) return
        if (result.status === 'error') {
          logger.error('Failed to load player track', { error: result.error })
          toast.error(result.error.message)
          return
        }
        setTrackCache({ key: selectedPlayer, points: result.data })
      })
      .catch(error => {
        if (cancelled) return
        logger.error('Failed to load player track', { error })
        toast.error(String(error))
      })
    return () => {
      cancelled = true
    }
  }, [open, selectedPlayer])
  const { computeTimeRanges, resetFilters } = annotationFilter

  // ── Derive unique players ──────────────────────────────────────────────────

  const playerList = (() => {
    const map = new Map<
      string,
      {
        playerId: string
        teamId: string
        side: TeamSide | null
        displayName: string
      }
    >()
    for (const player of trackedPlayers) {
      const key = `${player.teamId}__${player.playerId}`
      if (!map.has(key))
        map.set(key, {
          playerId: player.playerId,
          teamId: player.teamId,
          side: player.side,
          displayName: providerPlayerLabel(providerAnalysis, player.playerId),
        })
    }
    const arr = [...map.values()]
    arr.sort((a, b) => {
      if (a.teamId !== b.teamId) return a.teamId.localeCompare(b.teamId)
      return a.displayName.localeCompare(b.displayName)
    })
    return arr
  })()

  // useMemo / useCallback retained: `isHome` is referenced by the
  // metrics-rendering effect's deps below, and React Compiler can only
  // preserve memoization here if the dep chain (playerList → homeTeamId →
  // isHome) is itself memoised. Removing any of these wrappers makes
  // Compiler bail out on the surrounding component with
  // `react-compiler/react-compiler`.
  const teamIds = useMemo(
    () => [...new Set(playerList.map(p => p.teamId))].sort(),
    [playerList]
  )

  // The side arrives resolved from the provider roster. Falling back to the
  // first team id only matters for a dataset that never attributed sides at
  // all — and there the colour is arbitrary rather than wrong.
  const homeTeamId = useMemo(
    () =>
      playerList.find(player => player.side === 'home')?.teamId ?? teamIds[0],
    [playerList, teamIds]
  )

  const isHome = useCallback(
    (teamId: string) => teamId === homeTeamId,
    [homeTeamId]
  )

  // ── Collect player points ─────────────────────────────────────────────────

  const playerPoints = (() => {
    if (selectedPlayer === 'none') return [] as { x: number; y: number }[]
    const timeRanges = computeTimeRanges()
    return playerTrack
      .filter(
        point =>
          !timeRanges ||
          timeRanges.some(
            ([start, end]) => point.timestamp >= start && point.timestamp <= end
          )
      )
      .map(point => ({ x: point.x, y: point.y }))
  })()

  // ── Canvas rendering ──────────────────────────────────────────────────────

  useEffect(() => {
    if (!open) return

    // Use requestAnimationFrame to ensure the Dialog has mounted the canvas
    const raf = requestAnimationFrame(() => {
      const canvas = canvasRef.current
      if (!canvas) return

      // Set canvas size at device DPR for crisp export
      const dpr = window.devicePixelRatio || DEFAULT_DPR
      canvas.width = CANVAS_W * dpr
      canvas.height = CANVAS_H * dpr
      canvas.style.width = `${CANVAS_W}px`
      canvas.style.height = `${CANVAS_H}px`

      const ctx = canvas.getContext('2d')
      if (!ctx) return

      ctx.scale(dpr, dpr)

      // Clear
      ctx.fillStyle = '#FAFAFA'
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H)

      // ── Draw pitch ───────────────────────────────────────────────────────────

      const px = PADDING // pitch origin x
      const py = PADDING // pitch origin y
      const pw = CANVAS_PITCH_W
      const ph = CANVAS_PITCH_H
      const ppm = pw / PITCH_W // pixels per metre

      // Pitch background
      ctx.fillStyle = '#F0F5F0'
      ctx.fillRect(px, py, pw, ph)

      ctx.strokeStyle = '#9CA3AF'
      ctx.lineWidth = 1.5

      // Outline
      ctx.strokeRect(px, py, pw, ph)

      // Centre line
      ctx.beginPath()
      ctx.moveTo(px + pw / 2, py)
      ctx.lineTo(px + pw / 2, py + ph)
      ctx.stroke()

      // Centre circle
      ctx.beginPath()
      ctx.arc(px + pw / 2, py + ph / 2, 9.15 * ppm, 0, Math.PI * 2)
      ctx.stroke()

      // Centre spot
      ctx.beginPath()
      ctx.arc(px + pw / 2, py + ph / 2, 3, 0, Math.PI * 2)
      ctx.fillStyle = '#9CA3AF'
      ctx.fill()

      // Penalty areas
      const paDepth = 16.5 * ppm
      const paWidth = 40.32 * ppm
      const paY = py + (ph - paWidth) / 2
      ctx.strokeRect(px, paY, paDepth, paWidth)
      ctx.strokeRect(px + pw - paDepth, paY, paDepth, paWidth)

      // Goal areas
      const gaDepth = 5.5 * ppm
      const gaWidth = 18.32 * ppm
      const gaY = py + (ph - gaWidth) / 2
      ctx.strokeRect(px, gaY, gaDepth, gaWidth)
      ctx.strokeRect(px + pw - gaDepth, gaY, gaDepth, gaWidth)

      // Penalty spots
      const penSpot = 11 * ppm
      ctx.beginPath()
      ctx.arc(px + penSpot, py + ph / 2, 3, 0, Math.PI * 2)
      ctx.fill()
      ctx.beginPath()
      ctx.arc(px + pw - penSpot, py + ph / 2, 3, 0, Math.PI * 2)
      ctx.fill()

      // Penalty arcs
      const arcAngle = Math.acos(5.5 / 9.15)
      ctx.beginPath()
      ctx.arc(px + penSpot, py + ph / 2, 9.15 * ppm, -arcAngle, arcAngle)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(
        px + pw - penSpot,
        py + ph / 2,
        9.15 * ppm,
        Math.PI - arcAngle,
        Math.PI + arcAngle
      )
      ctx.stroke()

      // ── Draw KDE heatmap ─────────────────────────────────────────────────────

      if (selectedPlayer !== 'none' && playerPoints.length > 0) {
        const teamId = selectedPlayer.split('__')[0] ?? ''
        const home = isHome(teamId)
        const kde = computeKDE(
          playerPoints,
          PITCH_W,
          PITCH_H,
          KDE_GRID_W,
          KDE_GRID_H,
          renderBandwidth
        )

        if (kde.max > 0) {
          // Create an offscreen canvas for the heatmap
          const heatCanvas = document.createElement('canvas')
          heatCanvas.width = KDE_GRID_W
          heatCanvas.height = KDE_GRID_H
          const heatCtx = heatCanvas.getContext('2d')
          if (!heatCtx) return
          const imageData = heatCtx.createImageData(KDE_GRID_W, KDE_GRID_H)

          for (let i = 0; i < kde.grid.length; i++) {
            const val = (kde.grid[i] ?? 0) / kde.max // normalise 0–1
            const alpha = Math.pow(val, 0.6) // gamma for better visibility
            const idx = i * 4

            if (home) {
              // Red gradient: transparent → dark red
              imageData.data[idx] = Math.round(
                220 * alpha + 255 * (1 - alpha) * alpha
              ) // R
              imageData.data[idx + 1] = Math.round(38 * alpha) // G
              imageData.data[idx + 2] = Math.round(38 * alpha) // B
            } else {
              // Blue gradient: transparent → dark blue
              imageData.data[idx] = Math.round(30 * alpha) // R
              imageData.data[idx + 1] = Math.round(64 * alpha) // G
              imageData.data[idx + 2] = Math.round(
                220 * alpha + 255 * (1 - alpha) * alpha
              ) // B
            }
            imageData.data[idx + 3] = Math.round(alpha * 200) // A
          }

          heatCtx.putImageData(imageData, 0, 0)

          // Composite onto pitch with smoothing
          ctx.save()
          ctx.globalCompositeOperation = 'multiply'
          ctx.imageSmoothingEnabled = true
          ctx.imageSmoothingQuality = 'high'
          ctx.drawImage(heatCanvas, px, py, pw, ph)
          ctx.restore()

          // Re-draw pitch lines on top so they stay visible
          ctx.strokeStyle = '#9CA3AF'
          ctx.lineWidth = 1.5
          ctx.strokeRect(px, py, pw, ph)
          ctx.beginPath()
          ctx.moveTo(px + pw / 2, py)
          ctx.lineTo(px + pw / 2, py + ph)
          ctx.stroke()
          ctx.beginPath()
          ctx.arc(px + pw / 2, py + ph / 2, 9.15 * ppm, 0, Math.PI * 2)
          ctx.stroke()
          ctx.strokeRect(px, paY, paDepth, paWidth)
          ctx.strokeRect(px + pw - paDepth, paY, paDepth, paWidth)
          ctx.strokeRect(px, gaY, gaDepth, gaWidth)
          ctx.strokeRect(px + pw - gaDepth, gaY, gaDepth, gaWidth)
        }

        // ── Direction line (no arrowhead, no text) ─────────────────────────────

        const arrowY = py + ph + 14
        const midX = px + pw / 2
        const lineLen = 60

        ctx.strokeStyle = home ? '#DC2626' : '#2563EB'
        ctx.lineWidth = 2

        const direction = home ? 1 : -1
        ctx.beginPath()
        ctx.moveTo(midX - (direction * lineLen) / 2, arrowY)
        ctx.lineTo(midX + (direction * lineLen) / 2, arrowY)
        ctx.stroke()

        // Arrowhead
        const arrowHead = 10
        ctx.beginPath()
        ctx.moveTo(midX + (direction * lineLen) / 2, arrowY)
        ctx.lineTo(
          midX + direction * (lineLen / 2 - arrowHead),
          arrowY - arrowHead / 2
        )
        ctx.lineTo(
          midX + direction * (lineLen / 2 - arrowHead),
          arrowY + arrowHead / 2
        )
        ctx.closePath()
        ctx.fillStyle = home ? '#DC2626' : '#2563EB'
        ctx.fill()
      } else if (selectedPlayer === 'none') {
        // Placeholder text
        ctx.fillStyle = '#71717A'
        ctx.font = '14px Inter, sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText(
          t('analysis.heatmap.placeholder'),
          px + pw / 2,
          py + ph / 2
        )
      } else {
        // No data for this filter
        ctx.fillStyle = '#71717A'
        ctx.font = '14px Inter, sans-serif'
        ctx.textAlign = 'center'
        ctx.fillText(
          t('analysis.heatmap.noFilterData'),
          px + pw / 2,
          py + ph / 2
        )
      }
    }) // end requestAnimationFrame
    return () => cancelAnimationFrame(raf)
  }, [open, selectedPlayer, playerPoints, renderBandwidth, isHome, t])

  // ── Export helpers ─────────────────────────────────────────────────────────

  const canvasToUint8Array = async (): Promise<Uint8Array | null> => {
    const canvas = canvasRef.current
    if (!canvas) return null
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        b => (b ? resolve(b) : reject(new Error('No blob'))),
        'image/png'
      )
    )
    const buffer = await blob.arrayBuffer()
    return new Uint8Array(buffer)
  }

  const handleCopy = async () => {
    try {
      const bytes = await canvasToUint8Array()
      if (!bytes) return
      const image = await Image.fromBytes(bytes)
      await writeImage(image)
      toast.success(t('toast.success.heatmapCopied'))
    } catch (err) {
      logger.error('Clipboard copy failed', { error: err })
      toast.error(t('toast.error.heatmapCopyFailed'))
    }
  }

  const handleSave = async () => {
    try {
      const bytes = await canvasToUint8Array()
      if (!bytes) return
      const currentProject = useProjectStore.getState().currentProject
      const [, playerId] = (selectedPlayer ?? '').split('__')
      const fileName = `heatmap-${playerId || 'player'}.png`

      // Default path: {projectDir}/outputs/
      let defaultPath = fileName
      if (currentProject?.projectDir) {
        defaultPath = `${currentProject.projectDir}/outputs/${fileName}`
      }

      const path = await save({
        filters: [
          { name: t('analysis.heatmap.pngFilter'), extensions: ['png'] },
        ],
        defaultPath,
      })
      if (!path) return

      // Ensure parent directory exists
      const dir = path.substring(0, path.lastIndexOf('/'))
      if (dir) await mkdir(dir, { recursive: true })

      await writeFile(path, bytes)
      toast.success(t('toast.success.heatmapSaved'), { description: path })
    } catch (err) {
      logger.error('Heatmap save failed', { error: err })
      toast.error(t('toast.error.heatmapSaveFailed'))
    }
  }

  // Reset filters when dialog closes
  useEffect(() => {
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedPlayer('none')
      setBandwidth(3)
      resetFilters()
    }
  }, [open, resetFilters])

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={960}
        header={
          <DialogHeader>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <DialogTitle className="flex items-center gap-2">
                <Flame className="h-5 w-5" />
                {t('analysis.heatmap.title')}
              </DialogTitle>
              {hasData && (
                <div className="flex min-w-0 flex-col gap-2">
                  <Label className="text-xs text-foreground-subtle whitespace-nowrap">
                    {t('analysis.heatmap.bandwidth', {
                      value: bandwidth.toFixed(1),
                    })}
                  </Label>
                  <Slider
                    value={[bandwidth]}
                    onValueChange={v => setBandwidth(v[0] ?? 3)}
                    min={1}
                    max={10}
                    step={0.5}
                    className="w-28"
                  />
                </div>
              )}
            </div>
            <DialogDescription>
              {t('analysis.heatmap.description')}
            </DialogDescription>
          </DialogHeader>
        }
      >
        {!hasData ? (
          <div className="flex items-center gap-2 text-muted-foreground py-8 justify-center">
            <AlertCircle className="h-5 w-5" />
            <span>{t('analysis.heatmap.noData')}</span>
          </div>
        ) : (
          <div className="grid gap-4 py-2">
            {/* Filters Row */}
            <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-3">
              {/* Player Selector */}
              <div className="min-w-0 space-y-1">
                <Label className="text-xs text-foreground-subtle">
                  {t('analysis.heatmap.player')}
                </Label>
                <Select
                  value={selectedPlayer}
                  onValueChange={setSelectedPlayer}
                >
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue
                      placeholder={t('analysis.heatmap.selectPlayer')}
                    />
                  </SelectTrigger>
                  <SelectContent className="bg-panel border-border text-foreground max-h-64">
                    <SelectItem value="none">—</SelectItem>
                    {teamIds.map(tid => (
                      <div key={tid}>
                        <div className="px-2 py-1 text-[10px] font-semibold text-foreground-subtle uppercase">
                          {providerTeamLabel(providerAnalysis, tid) ||
                            (isHome(tid)
                              ? t('analysis.heatmap.homePlayer')
                              : t('analysis.heatmap.awayPlayer'))}
                        </div>
                        {playerList
                          .filter(p => p.teamId === tid)
                          .map(p => (
                            <SelectItem
                              key={`${p.teamId}__${p.playerId}`}
                              value={`${p.teamId}__${p.playerId}`}
                            >
                              <span className="flex items-center gap-1.5">
                                <span
                                  className="w-2 h-2 rounded-full"
                                  style={{
                                    background: isHome(p.teamId)
                                      ? '#EF4444'
                                      : '#3B82F6',
                                  }}
                                />
                                {p.displayName}
                              </span>
                            </SelectItem>
                          ))}
                      </div>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <AnnotationFilterSelects {...annotationFilter} />
            </div>

            {/* Canvas with context menu */}
            <ContextMenu>
              <ContextMenuTrigger>
                <div className="flex justify-center bg-panel-active rounded-lg border border-divider-strong p-2">
                  <canvas
                    ref={canvasRef}
                    style={{
                      width: CANVAS_W,
                      maxWidth: '100%',
                      height: 'auto',
                      aspectRatio: `${CANVAS_W}/${CANVAS_H}`,
                    }}
                  />
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent className="bg-panel border-border text-foreground">
                <ContextMenuItem onClick={handleCopy}>
                  <Copy className="mr-2 h-4 w-4" />
                  {t('analysis.heatmap.copyClipboard')}
                </ContextMenuItem>
                <ContextMenuItem onClick={handleSave}>
                  <Download className="mr-2 h-4 w-4" />
                  {t('analysis.heatmap.savePng')}
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>

            {/* Info footer. While the track loads, say so rather than
                reporting zero points as if the player never moved. */}
            {selectedPlayer !== 'none' && isTrackLoading && (
              <div className="text-xs text-foreground-subtle text-center">
                {t('analysis.heatmap.loadingTrack')}
              </div>
            )}
            {selectedPlayer !== 'none' && !isTrackLoading && (
              <div className="text-xs text-foreground-subtle text-center">
                {t('analysis.heatmap.infoPts', {
                  pts: playerPoints.length.toLocaleString(),
                })}{' '}
                {/* The caption describes the drawn image, so it follows the
                    debounced value rather than the slider's live one. */}
                · σ = {renderBandwidth.toFixed(1)}m ·{' '}
                {t('analysis.heatmap.infoGrid', {
                  w: KDE_GRID_W,
                  h: KDE_GRID_H,
                })}{' '}
                ·{' '}
                {t('analysis.heatmap.infoExport', {
                  w: CANVAS_W * (window.devicePixelRatio || DEFAULT_DPR),
                  h: CANVAS_H * (window.devicePixelRatio || DEFAULT_DPR),
                })}
              </div>
            )}
          </div>
        )}
      </AdaptiveDialogContent>
    </Dialog>
  )
}
