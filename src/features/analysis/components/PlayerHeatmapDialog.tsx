import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AlertCircle, Copy, Download, Flame } from 'lucide-react'
import { toast } from 'sonner'
import { Image } from '@tauri-apps/api/image'
import { writeImage } from '@tauri-apps/plugin-clipboard-manager'
import { save } from '@tauri-apps/plugin-dialog'
import { mkdir, writeFile } from '@tauri-apps/plugin-fs'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Dialog, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { logger } from '@/lib/logger'
import { cn } from '@/lib/utils'
import {
  AdaptiveDialogContent,
  ANALYSIS_WIDTH,
} from '@/shared/components/AdaptiveDialog'
import { Segments } from '@/shared/components/Segments'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useDataClock } from '../hooks/useDataClock'
import { NOT_COMPARED, usePlayerComparison } from '../hooks/usePlayerComparison'
import { usePlayers } from '../hooks/usePlayers'
import { usePlayerTrack } from '../hooks/usePlayerTrack'
import {
  useDatasetVersion,
  usePlayerScope,
  type PlayerScopeState,
} from '../hooks/useScope'
import { inTimeRanges, type TimeRange } from '../utils/analysisRanges'
import {
  attackingRight,
  drawHeatmap,
  HEATMAP_GRID,
  HEATMAP_SIZE,
  heatmapScale,
} from '../utils/heatmapCanvas'
import {
  numberedName,
  playerTeam,
  type Player,
} from '../utils/playerComparison'
import { playerRanges } from '../utils/playerScopes'
import { providerTeamLabel } from '../utils/providerLabels'
import { CompareActions } from './PlayerComparison'
import { ScopeBar } from './ScopeBar'
import { SpatialMaps, type Areas } from './SpatialMaps'

/** How long the slider must rest before the maps are drawn anew. */
const SMOOTHING_DEBOUNCE_MS = 80

interface PlayerHeatmapDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function PlayerHeatmapDialog({
  open,
  onOpenChange,
}: PlayerHeatmapDialogProps) {
  const { t } = useTranslation()
  const hasData = useTrackingStore(state => state.hasData)
  const version = useDatasetVersion()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={ANALYSIS_WIDTH}
        aria-describedby={undefined}
        header={
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Flame className="size-5" />
              {t('analysis.heatmap.title')}
            </DialogTitle>
          </DialogHeader>
        }
      >
        {hasData ? (
          <Heatmaps key={version} onJump={() => onOpenChange(false)} />
        ) : (
          <div className="flex items-center gap-2 text-muted-foreground py-8 justify-center">
            <AlertCircle className="h-5 w-5" />
            <span>{t('analysis.heatmap.noData')}</span>
          </div>
        )}
      </AdaptiveDialogContent>
    </Dialog>
  )
}

function Heatmaps({ onJump }: { onJump: () => void }) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const scope = usePlayerScope()
  const isMapped = !!useDataClock().toVideo
  const players = usePlayers()
  const [view, setView] = useState<'heat' | 'area'>('heat')
  const [selected, setSelected] = useState<string>()
  const [comparison, setComparison] = useState(NOT_COMPARED)
  // The player compared stays even where the filter leaves them out, also
  // after the end, until listed again or another one is chosen.
  const [isKept, setIsKept] = useState(false)
  const [areas, setAreas] = useState<Areas | null>(null)
  const [bandwidth, setBandwidth] = useState(3)
  // A drag emits a value a pointer move, more than a redraw should follow.
  const [drawnBandwidth, setDrawnBandwidth] = useState(3)
  useEffect(() => {
    const timer = setTimeout(
      () => setDrawnBandwidth(bandwidth),
      SMOOTHING_DEBOUNCE_MS
    )
    return () => clearTimeout(timer)
  }, [bandwidth])

  const { team } = scope.live.filter
  const listed = players.filter(p => !team || p.side === team)
  const isListed = listed.some(p => p.key === selected)
  if (isKept && comparison === NOT_COMPARED && isListed) setIsKept(false)
  const player =
    (isKept ? players : listed).find(p => p.key === selected) ?? listed[0]
  const compared = usePlayerComparison(
    scope,
    player,
    players,
    comparison,
    next => {
      setComparison(next)
      setSelected(player?.key)
      setIsKept(true)
    }
  )
  const frames = compared.panel('frames')
  // Compared by the time in an area, from the heatmap too.
  const isArea = view === 'area' || !!compared.sides || frames.forceOpen

  const smoothing = (
    <label className="flex items-center gap-2 whitespace-nowrap">
      {t('analysis.heatmap.smoothing')}
      <input
        type="range"
        className="min-w-0"
        min={1}
        max={10}
        step={0.5}
        value={bandwidth}
        onChange={event => setBandwidth(event.target.valueAsNumber)}
      />
      <bdi className="w-10 tabular-nums">{bandwidth} m</bdi>
    </label>
  )

  return (
    <div className="grid min-w-0 gap-4 text-xs">
      <ScopeBar
        shared={scope.shared}
        range={compared.range}
        isUnmapped={!isMapped}
        panel={compared.panel('filter')}
        isExplicit={!!compared.kind}
        hint={compared.hint}
        actions={
          player && <CompareActions comparison={compared} hasFrames={isArea} />
        }
      />
      {player ? (
        <div
          className={cn(
            'grid min-w-0 items-start gap-4',
            !compared.sides && 'grid-cols-[11rem_minmax(0,1fr)]'
          )}
        >
          {!compared.sides && (
            <PlayerList
              players={listed}
              selected={player}
              onSelect={key => {
                setSelected(key)
                setIsKept(false)
                setComparison(NOT_COMPARED)
              }}
            />
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-3">
            {compared.sides ? (
              // Two players head their own sides.
              compared.kind === 'periods' && (
                <p className="basis-full text-sm">
                  <span className="text-muted-foreground">
                    {playerTeam(player, analysis, t)}
                  </span>{' '}
                  <span className="font-medium">{numberedName(player)}</span>
                </p>
              )
            ) : (
              <Segments
                name="heatmap-view"
                label={t('analysis.view')}
                value={view}
                onChange={setView}
                options={[
                  { value: 'heat', label: t('analysis.heatmap.map') },
                  { value: 'area', label: t('analysis.heatmap.area') },
                ]}
              />
            )}
            {isArea ? (
              <SpatialMaps
                key={player.key}
                player={player}
                comparison={compared}
                areas={areas}
                onAreas={setAreas}
                bandwidth={drawnBandwidth}
                smoothing={smoothing}
                onJump={onJump}
              />
            ) : (
              <Heatmap
                key={player.key}
                player={player}
                scope={scope}
                bandwidth={drawnBandwidth}
                smoothing={smoothing}
              />
            )}
          </div>
        </div>
      ) : (
        <p className="py-12 text-center text-sm text-muted-foreground">
          {t('analysis.scope.empty')}
        </p>
      )}
    </div>
  )
}

function PlayerList({
  players,
  selected,
  onSelect,
}: {
  players: Player[]
  selected: Player
  onSelect: (key: string) => void
}) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  return (
    <div
      role="radiogroup"
      aria-label={t('analysis.heatmap.player')}
      className="max-h-[calc(100dvh-13rem)] space-y-3 overflow-y-auto overscroll-contain"
    >
      {[...new Set(players.map(p => p.teamId))].map(teamId => (
        <fieldset key={teamId}>
          <legend className="px-2 pb-1 font-medium text-muted-foreground">
            {providerTeamLabel(analysis, teamId) ||
              t('analysis.metrics.unknownTeam')}
          </legend>
          {players
            .filter(p => p.teamId === teamId)
            .map(p => (
              <label
                key={p.key}
                className="relative flex cursor-pointer items-baseline gap-2 rounded-md px-2 py-1 hover:bg-panel-hover has-checked:bg-primary/15 has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset"
              >
                {/* One name for both teams: the arrows go through them all. */}
                <input
                  type="radio"
                  name="heatmap-player"
                  className="sr-only"
                  checked={p.key === selected.key}
                  onChange={() => onSelect(p.key)}
                />
                {p.jersey !== null && (
                  <span className="w-5 shrink-0 text-end tabular-nums text-muted-foreground">
                    {p.jersey}
                  </span>
                )}
                <span className="min-w-0 truncate" title={p.name}>
                  {p.name}
                </span>
              </label>
            ))}
        </fieldset>
      ))}
    </div>
  )
}

function Heatmap({
  player: { playerId, teamId, side, name },
  scope: { project, live },
  bandwidth,
  smoothing,
}: {
  player: Player
  scope: PlayerScopeState
  bandwidth: number
  smoothing: React.ReactNode
}) {
  const { t } = useTranslation()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const annotations = useAnnotationStore(state => state.annotations).filter(
    a => a.projectId === project
  )
  const clock = useDataClock()
  const track = usePlayerTrack(project, teamId, playerId)
  // The frames belong to the area view.
  const ranges = JSON.stringify(
    playerRanges({ ...live, crop: null }, side, annotations, clock)
  )
  // Drawing follows the points, so they keep their identity between renders.
  const points = useMemo(
    () =>
      attackingRight(
        (track?.points ?? []).filter(({ timestamp }) =>
          inTimeRanges(JSON.parse(ranges) as TimeRange[] | null, timestamp)
        ),
        side
      ),
    [track, ranges, side]
  )

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    // At the screen's own density, which a saved picture keeps.
    const scale = window.devicePixelRatio || 2
    canvas.width = HEATMAP_SIZE.width * scale
    canvas.height = HEATMAP_SIZE.height * scale
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.scale(scale, scale)
    drawHeatmap(ctx, points, side, bandwidth)
  }, [points, side, bandwidth])

  const picture = async () => {
    const canvas = canvasRef.current
    if (!canvas) throw new Error('No canvas')
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        b => (b ? resolve(b) : reject(new Error('No blob'))),
        'image/png'
      )
    )
    return new Uint8Array(await blob.arrayBuffer())
  }
  const copy = async () => {
    try {
      await writeImage(await Image.fromBytes(await picture()))
      toast.success(t('toast.success.heatmapCopied'))
    } catch (error) {
      logger.error('Clipboard copy failed', { error })
      toast.error(t('toast.error.heatmapCopyFailed'))
    }
  }
  const savePicture = async () => {
    try {
      const bytes = await picture()
      const dir = useProjectStore.getState().currentProject?.projectDir
      const fileName = `heatmap-${playerId}.png`
      const path = await save({
        filters: [
          { name: t('analysis.heatmap.pngFilter'), extensions: ['png'] },
        ],
        defaultPath: dir ? `${dir}/outputs/${fileName}` : fileName,
      })
      if (!path) return
      const parent = path.substring(0, path.lastIndexOf('/'))
      if (parent) await mkdir(parent, { recursive: true })
      await writeFile(path, bytes)
      toast.success(t('toast.success.heatmapSaved'), { description: path })
    } catch (error) {
      logger.error('Heatmap save failed', { error })
      toast.error(t('toast.error.heatmapSaveFailed'))
    }
  }

  const isEmpty = points.length === 0
  const { team } = live.filter
  const reason =
    team && team !== side
      ? t('analysis.scope.notInTeam')
      : t('analysis.scope.empty')
  const message = !track
    ? t('analysis.heatmap.loadingTrack')
    : (track.error ?? (isEmpty ? reason : undefined))
  const scale = window.devicePixelRatio || 2
  return (
    <>
      <div className="ms-auto flex gap-2">
        <Button
          variant="outline"
          size="icon"
          className="size-8"
          aria-label={t('analysis.heatmap.copy')}
          title={t('analysis.heatmap.copy')}
          disabled={isEmpty}
          onClick={copy}
        >
          <Copy className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          variant="outline"
          size="icon"
          className="size-8"
          aria-label={t('analysis.heatmap.save')}
          title={t('analysis.heatmap.save')}
          disabled={isEmpty}
          onClick={savePicture}
        >
          <Download className="size-3.5" aria-hidden="true" />
        </Button>
      </div>
      <div className="mx-auto w-full max-w-[calc((100dvh-15rem)*1.42)] space-y-2">
        <ContextMenu>
          <ContextMenuTrigger disabled={isEmpty} className="block">
            <div className="relative">
              <canvas
                ref={canvasRef}
                role="img"
                aria-label={name}
                className="block w-full rounded-lg border border-border"
                style={{
                  aspectRatio: `${HEATMAP_SIZE.width}/${HEATMAP_SIZE.height}`,
                }}
                title={
                  isEmpty
                    ? undefined
                    : [
                        t('analysis.heatmap.infoPts', {
                          pts: points.length.toLocaleString(),
                        }),
                        t('analysis.heatmap.infoGrid', {
                          w: HEATMAP_GRID.width,
                          h: HEATMAP_GRID.height,
                        }),
                        t('analysis.heatmap.infoExport', {
                          w: HEATMAP_SIZE.width * scale,
                          h: HEATMAP_SIZE.height * scale,
                        }),
                      ].join(', ')
                }
              />
              {message && (
                <p
                  role={track?.error ? 'alert' : 'status'}
                  className={cn(
                    'absolute inset-0 flex items-center justify-center p-8 text-center text-sm',
                    // The pitch is light in every theme.
                    track?.error ? 'text-red-700' : 'text-black/60'
                  )}
                >
                  {message}
                </p>
              )}
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem onClick={copy}>
              <Copy className="me-2 h-4 w-4" />
              {t('analysis.heatmap.copyClipboard')}
            </ContextMenuItem>
            <ContextMenuItem onClick={savePicture}>
              <Download className="me-2 h-4 w-4" />
              {t('analysis.heatmap.savePng')}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span dir="ltr" className="flex items-center gap-2">
            {t('analysis.heatmap.low')}
            <span
              aria-hidden="true"
              // From border to border: under it the gradient would begin anew.
              className="h-2.5 w-24 rounded-sm border border-border bg-[#F0F5F0] bg-origin-border"
              style={{ backgroundImage: heatmapScale(side) }}
            />
            {t('analysis.heatmap.high')}
          </span>
          {smoothing}
        </div>
      </div>
    </>
  )
}
