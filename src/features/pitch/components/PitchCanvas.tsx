import {
  useRef,
  useEffect,
  useState,
  forwardRef,
  useImperativeHandle,
} from 'react'
import { Stage, Layer, Rect, Line, Circle, Arc, Group } from 'react-konva'
import Konva from 'konva'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import {
  getPitchDimensions,
  PADDING_METERS,
  PITCH_LENGTH_WITH_PADDING,
} from '../utils/coordinates'
import {
  isSourceRotated,
  type InterpolatedPlayer,
} from '@/features/sync/utils/interpolation'
import { computeConvexHull, computePolygonArea } from '../utils/convexHull'
import { isGoalkeeper } from '../utils/goalkeeper'
import { computeVoronoi, type VoronoiInputPlayer } from '../utils/voronoi'
import {
  assignPlayersToLines,
  createExportFormation,
  isFrameDead,
  type FormationResult,
} from '../utils/formation'
import {
  buildPitchJerseyLookup,
  resolvePitchJerseyLabel,
} from '../utils/playerJersey'
import {
  computeMarking,
  createInitialMarkingState,
  type MarkingState,
  type MarkingResult,
  computeDeadBallOpacity,
} from '../utils/marking'
import { recordTick, measure } from '@/lib/perf'
import { useRenderCounter } from '@/hooks/useRenderCounter'
import {
  DEFAULT_PITCH_APPEARANCE,
  getPitchPalette,
  type PitchAppearance,
  type PitchPalette,
} from '../pitchPalette'
import { injectPngDpi } from '../utils/pngDpi'
import { useTranslation } from 'react-i18next'
import {
  pitchAreaComparisonText,
  pitchFormationLabelText,
  pitchLengthText,
  pitchWidthText,
} from '../utils/metricLabels'
import {
  getStageExportPixelRatio,
  PITCH_EXPORT_HEIGHT,
  PITCH_EXPORT_WIDTH,
} from '../utils/exportRaster'

/** DPI the copied still image declares and is actually rendered at. */
const PITCH_IMAGE_DPI = 300

/**
 * Fill for a player the dataset never attributed to a side. Deliberately not
 * either team's colour: `side` is three-state, and drawing `null` in the away
 * blue (what `player.side === 'home'` collapsed to) asserts a team membership
 * the data does not contain.
 */
const UNATTRIBUTED_PLAYER_COLOR = '#9CA3AF'

export interface PitchCanvasRef {
  getStage: () => Konva.Stage | null
  copyImage: () => Promise<void>
  renderFrameAtTime: (time: number) => HTMLCanvasElement | null
  restoreLiveFrame: (time: number) => void
}

interface PitchCanvasProps {
  appearance?: PitchAppearance
}

/**
 * PitchCanvas - High-Performance 2D pitch visualization
 * Uses requestAnimationFrame loop and imperative Konva updates
 * to bypass React state cycles for smooth 60fps rendering.
 */
export const PitchCanvas = forwardRef<PitchCanvasRef, PitchCanvasProps>(
  function PitchCanvas({ appearance = DEFAULT_PITCH_APPEARANCE }, ref) {
    useRenderCounter('PitchCanvas')
    const { i18n: activeI18n } = useTranslation()
    const containerRef = useRef<HTMLDivElement>(null)
    const layerRef = useRef<Konva.Layer>(null)
    const updateFrameRef = useRef<((overrideTime?: number) => void) | null>(
      null
    )
    const animationRef = useRef<Konva.Animation | null>(null)

    useImperativeHandle(ref, () => ({
      getStage: () => layerRef.current?.getStage() ?? null,
      copyImage: async () => {
        const stage = layerRef.current?.getStage()
        if (!stage) {
          throw new Error('Pitch canvas is not ready')
        }
        // Size the output from the canonical export raster, not the stage: the
        // Pitch panel is resizable, and a ratio taken from the stage alone
        // would make the pixel count — and so the physical size the injected
        // pHYs chunk promises — depend on how wide the panel happens to be.
        const sourceBlob = (await stage.toBlob({
          width: stage.width(),
          height: stage.height(),
          pixelRatio: getStageExportPixelRatio(stage.width(), PITCH_IMAGE_DPI),
        })) as Blob | null
        if (!sourceBlob) {
          throw new Error('Failed to encode pitch image')
        }
        const buffer = await sourceBlob.arrayBuffer()
        const bytes = injectPngDpi(new Uint8Array(buffer), PITCH_IMAGE_DPI)
        const blob = new Blob([bytes], { type: 'image/png' })

        if (
          navigator.clipboard &&
          window.ClipboardItem &&
          (typeof ClipboardItem.supports !== 'function' ||
            ClipboardItem.supports('image/png'))
        ) {
          try {
            await navigator.clipboard.write([
              new ClipboardItem({ 'image/png': blob }),
            ])
            return
          } catch {
            // Native fallback below also works when browser clipboard
            // permissions or WebView format negotiation reject the write.
          }
        }

        const { writeImage } =
          await import('@tauri-apps/plugin-clipboard-manager')
        const { Image } = await import('@tauri-apps/api/image')
        const image = await Image.fromBytes(bytes)
        await writeImage(image)
      },
      renderFrameAtTime: (targetTime: number) => {
        const stage = layerRef.current?.getStage()
        if (!stage) return null
        // The live loop would keep repainting the layer from `video.currentTime`
        // between exported frames. Its paused fast path makes that cheap rather
        // than wrong, but stopping it removes the interleaving entirely.
        // `restoreLiveFrame` restarts it, and both calls are idempotent.
        animationRef.current?.stop()
        exportFormationRef.current ??= createExportFormation(
          useTrackingStore.getState().detectFormationAt
        )
        updateFrameRef.current?.(targetTime)
        const source = stage.toCanvas({
          width: stage.width(),
          height: stage.height(),
          pixelRatio: getStageExportPixelRatio(stage.width()),
        })
        if (
          source.width === PITCH_EXPORT_WIDTH &&
          source.height === PITCH_EXPORT_HEIGHT
        ) {
          return source
        }

        // Rounding of the stage's fractional CSS size can leave the raster a
        // pixel off; the encoder demands an exact size for every frame.
        const output = document.createElement('canvas')
        output.width = PITCH_EXPORT_WIDTH
        output.height = PITCH_EXPORT_HEIGHT
        const context = output.getContext('2d')
        if (!context) return null
        context.drawImage(source, 0, 0, PITCH_EXPORT_WIDTH, PITCH_EXPORT_HEIGHT)
        return output
      },
      restoreLiveFrame: (targetTime: number) => {
        const stage = layerRef.current?.getStage()
        animationRef.current?.start()
        // Ends the export, so this redraw shows the live formation again.
        exportFormationRef.current = null
        invalidateFastPath()
        updateFrameRef.current?.(targetTime)
        stage?.draw()
      },
    }))
    const [dimensions, setDimensions] = useState({ width: 400, height: 260 })
    const showTeamCenter = useTrackingStore(state => state.showTeamCenter)
    const providerAnalysis = useTrackingStore(state => state.providerAnalysis)
    const residentFrames = useTrackingStore(state => state.frames)
    const appearanceRef = useRef(appearance)
    const jerseyLookupRef = useRef(buildPitchJerseyLookup(providerAnalysis))

    // Cache for Konva Nodes to avoid repeated creation
    const nodesRef = useRef<Map<string, Konva.Node>>(new Map())

    const currentFrame = usePlaybackStore(state => state.currentFrame)

    // Last render parameters to skip calculations and draw call if unchanged
    const lastRenderTimeRef = useRef<number>(-1)
    const lastFlippedRef = useRef<boolean | null>(null)
    const lastShowTrailsRef = useRef<boolean | null>(null)
    const lastShowVoronoiRef = useRef<boolean | null>(null)
    const lastShowConvexHullRef = useRef<boolean | null>(null)
    const lastShowMarkingRef = useRef<boolean | null>(null)
    const lastShowFormationRef = useRef<boolean | null>(null)
    const lastShowFormationAnchorsRef = useRef<boolean | null>(null)
    const lastFormationResultRef = useRef<FormationResult | null>(null)
    const lastShowTeamCenterRef = useRef<boolean | null>(null)

    // Playhead time of the last formation recompute, to throttle the (heavy)
    // sliding-window re-detection as the video plays.
    const lastFormationTimeRef = useRef(-Infinity)

    // Formation state of the running export, `null` outside one. Not part of
    // `invalidateFastPath`: a window load mid-export must not restart it.
    const exportFormationRef = useRef<ReturnType<
      typeof createExportFormation
    > | null>(null)

    // Sliding history of computed player canvas coordinates to optimize player trails (0 store calls/smoothing calls during playback)
    const historyQueueRef = useRef<
      { time: number; positions: Map<string, { x: number; y: number }> }[]
    >([])

    const markingStateRef = useRef<MarkingState>(createInitialMarkingState())
    // Marking classification is gated to real data-frame changes (not every RAF
    // tick) so the temporal smoothing in computeMarking counts ~40ms frames
    // rather than ~16ms render frames — otherwise man/zonal/free flips far too
    // fast and velocities are computed across noise-level dt. The last result is
    // reused between data frames; rendering still re-projects it every RAF.
    const lastMarkingFrameIdRef = useRef<number | null>(null)
    const lastMarkingResultRef = useRef<MarkingResult | null>(null)

    /**
     * Drop everything the paused fast path uses to decide "nothing changed".
     *
     * `updateFrame` returns immediately when the playhead and the overlay
     * toggles all match the previous tick — which is what keeps a paused pitch
     * at 0% CPU. A paused video produces no new playhead time, so anything else
     * that changes what a frame should look like (the canvas being resized and
     * its nodes destroyed, a new provider, a late-arriving data window,
     * appearance, language) has to say so here, or the guard holds and the
     * overlay silently stops matching its inputs. Cheap: the next tick just
     * does one full redraw.
     */
    const invalidateFastPath = () => {
      lastRenderTimeRef.current = -1
      lastFlippedRef.current = null
      lastShowTrailsRef.current = null
      lastShowVoronoiRef.current = null
      lastShowConvexHullRef.current = null
      lastShowMarkingRef.current = null
      lastShowFormationRef.current = null
      lastShowFormationAnchorsRef.current = null
      lastFormationResultRef.current = null
      lastShowTeamCenterRef.current = null
      historyQueueRef.current = []
      markingStateRef.current = createInitialMarkingState()
      lastMarkingFrameIdRef.current = null
      lastMarkingResultRef.current = null
      lastFormationTimeRef.current = -Infinity
    }

    // Responsive sizing with ResizeObserver
    useEffect(() => {
      if (!containerRef.current) return

      const updateSize = () => {
        if (containerRef.current) {
          const { offsetWidth, offsetHeight } = containerRef.current
          const pitchDims = getPitchDimensions(offsetWidth, offsetHeight)
          setDimensions(pitchDims)
        }
      }

      // Initial size
      updateSize()

      const observer = new ResizeObserver(() => updateSize())
      observer.observe(containerRef.current)

      return () => observer.disconnect()
    }, [])

    const { width, height } = dimensions
    const palette = getPitchPalette(appearance)

    // Animation Loop
    useEffect(() => {
      // Clear the layer whenever this effect re-runs; the loop re-creates the
      // nodes.
      if (layerRef.current) {
        layerRef.current.destroyChildren()
        nodesRef.current.clear()
        // Every node this effect's guard would have skipped redrawing is gone,
        // so the next tick has to do the full pass — see `invalidateFastPath`.
        invalidateFastPath()
      }

      // `overrideTime` renders a specific instant instead of the playhead, for
      // frame-by-frame export. It also switches off the live-render bookkeeping
      // below — the paused fast path, formation detection and the layer
      // repaint — so an export never disturbs what the panel is showing.
      const updateFrame = (overrideTime?: number) => {
        recordTick('pitchRaf')
        const video = document.querySelector('video')
        const currentTime =
          overrideTime !== undefined
            ? overrideTime
            : video
              ? video.currentTime
              : 0

        // If playhead jumped significantly, clear the history queue
        if (
          lastRenderTimeRef.current !== -1 &&
          Math.abs(currentTime - lastRenderTimeRef.current) > 0.5
        ) {
          historyQueueRef.current = []
        }

        const store = useTrackingStore.getState()
        const pitchFlipped = store.pitchFlipped
        const showTrails = store.showTrails
        const showVoronoi = store.showVoronoi
        const showConvexHull = store.showConvexHull
        const showMarking = store.showMarking
        const showFormation = store.showFormation
        const showFormationAnchors = store.showFormationAnchors
        const showTeamCenter = store.showTeamCenter

        // Performance Optimization: If the video is paused and no overlays or flip states changed,
        // skip all calculations and Konva updates entirely to achieve 0% CPU overhead.
        if (
          overrideTime === undefined &&
          currentTime === lastRenderTimeRef.current &&
          pitchFlipped === lastFlippedRef.current &&
          showTrails === lastShowTrailsRef.current &&
          showVoronoi === lastShowVoronoiRef.current &&
          showConvexHull === lastShowConvexHullRef.current &&
          showMarking === lastShowMarkingRef.current &&
          showFormation === lastShowFormationRef.current &&
          showFormationAnchors === lastShowFormationAnchorsRef.current &&
          store.formationResult === lastFormationResultRef.current &&
          showTeamCenter === lastShowTeamCenterRef.current
        ) {
          return
        }

        if (overrideTime === undefined) {
          lastRenderTimeRef.current = currentTime
          // Recorded up front: with no frame at the playhead the pass returns
          // early, and a changed result would otherwise defeat the guard on
          // every tick while paused.
          lastFormationResultRef.current = store.formationResult
        }

        // Passed the paused/unchanged guard → this RAF tick does real overlay
        // work. `pitchWork`/s is the effective overlay fps during playback.
        recordTick('pitchWork')

        const frame = store.getFrameAtTime(currentTime)

        // Inside the error boundary: `computeMarking` and
        // `computeDeadBallOpacity` read loose provider attributes off the
        // frame, and anything thrown here would otherwise escape into
        // Konva's global animation loop and stop every overlay in the window.
        try {
          let markingResult = null
          if (showMarking && frame) {
            // Only re-run classification when the underlying data frame advances;
            // reuse the cached result on intervening render frames.
            if (frame.frameId !== lastMarkingFrameIdRef.current) {
              const { result, nextState } = measure('marking', () =>
                computeMarking(
                  frame,
                  markingStateRef.current,
                  frame.ball,
                  store.homeGkId,
                  store.awayGkId
                )
              )
              markingStateRef.current = nextState
              lastMarkingFrameIdRef.current = frame.frameId
              lastMarkingResultRef.current = result
            }
            markingResult = lastMarkingResultRef.current
          }

          // Out-of-play frames are non-tactical. We still skip formation *detection*
          // while dead, but the overlay fades out/in (shared dead-ball ramp) rather
          // than hard-cutting — matching the marking network.
          const ballDead = frame ? isFrameDead(frame) : false
          const deadBallOpacity =
            frame && (showMarking || store.showFormation)
              ? computeDeadBallOpacity(store.frames, frame)
              : 1.0

          // Re-detect the formation over a sliding window as the playhead advances
          // (or jumps on a scrub), so the label and lines track the current phase.
          // Live playback defers off the RAF frame; an MP4 export detects
          // synchronously at `overrideTime`, in its own state, so a live
          // recompute between two exported frames cannot change the clip.
          let formationResult = store.formationResult
          if (store.showFormation && overrideTime !== undefined) {
            const exportFormation = exportFormationRef.current
            if (exportFormation) {
              formationResult = exportFormation(overrideTime, ballDead)
            }
          } else if (
            store.showFormation &&
            !ballDead &&
            Math.abs(currentTime - lastFormationTimeRef.current) > 2
          ) {
            lastFormationTimeRef.current = currentTime
            setTimeout(
              () => useTrackingStore.getState().recomputeFormation(currentTime),
              0
            )
          }

          const layer = layerRef.current
          if (!layer || !frame) {
            // Seeking into an unloaded window must not leave the previous
            // playhead's players on the pitch (or in an exported frame).
            if (layer) {
              nodesRef.current.forEach(node => node.visible(false))
              if (overrideTime !== undefined) layer.draw()
              else layer.batchDraw()
            }
            return
          }

          // Stored positions always have home attacking +x. Undo that rotation
          // so the pitch keeps the video's ends through the change of ends.
          const isFlipped = pitchFlipped !== isSourceRotated(frame)

          // 1. Update/Create Players
          const processedIds = new Set<string>()
          // Live (interpolated) projected positions, keyed by `teamId-playerId`,
          // so marking overlays glue to the dots instead of the cached data-frame
          // coordinates baked into the per-data-frame MarkingResult.
          const livePos = new Map<string, { x: number; y: number }>()
          const ppm = width / PITCH_LENGTH_WITH_PADDING // Pixels per meter
          const dt = 0.1 // Time step for trails (seconds)

          // Light helper to transform raw coordinates with flip support
          const toCanvasCoords = (rawX: number, rawY: number) => {
            const rx = isFlipped ? -rawX : rawX
            const ry = isFlipped ? -rawY : rawY
            return {
              x: (rx + 52.5 + PADDING_METERS) * ppm,
              y: (-ry + 34 + PADDING_METERS) * ppm,
            }
          }

          // Scale Radius constant
          const playerRadius = Math.min(10, Math.max(7, 0.75 * ppm))
          const isGrass = appearanceRef.current === 'grass'

          const homePoints: { x: number; y: number }[] = []
          const homePointsRaw: { x: number; y: number }[] = []
          const awayPoints: { x: number; y: number }[] = []
          const awayPointsRaw: { x: number; y: number }[] = []
          const voronoiPlayers: VoronoiInputPlayer[] = []

          // Pre-index trail frames for O(1) player coordinate lookup
          const indexedTrailFrames: Map<string, { x: number; y: number }>[] = []
          if (showTrails) {
            for (let i = 1; i <= 5; i++) {
              const targetTime = currentTime - i * dt

              // Find the two cached entries that bracket targetTime (itemA <= targetTime <= itemB)
              let itemA: (typeof historyQueueRef.current)[number] | null = null
              let itemB: (typeof historyQueueRef.current)[number] | null = null

              for (const item of historyQueueRef.current) {
                if (item.time <= targetTime) {
                  if (!itemA || item.time > itemA.time) {
                    itemA = item
                  }
                }
                if (item.time >= targetTime) {
                  if (!itemB || item.time < itemB.time) {
                    itemB = item
                  }
                }
              }

              // Cache hit: if we have both bracketing items and their span is reasonable (e.g. within 100ms)
              if (itemA && itemB && Math.abs(itemB.time - itemA.time) < 0.1) {
                const playerMap = new Map<string, { x: number; y: number }>()
                const timeDiff = itemB.time - itemA.time
                const alpha =
                  timeDiff > 0.0001 ? (targetTime - itemA.time) / timeDiff : 0

                // Capture the narrowed non-null `itemB` so the forEach closure
                // keeps the narrowing (TS widens it back inside a callback).
                const bracketB = itemB
                // Interpolate coordinates for all players present in itemA
                itemA.positions.forEach((posA, key) => {
                  const posB = bracketB.positions.get(key)
                  if (posB) {
                    const x = posA.x + alpha * (posB.x - posA.x)
                    const y = posA.y + alpha * (posB.y - posA.y)
                    playerMap.set(key, { x, y })
                  } else {
                    playerMap.set(key, posA)
                  }
                })
                indexedTrailFrames.push(playerMap)
              } else {
                // Fallback to getFrameAtTime on cache miss (e.g. seeking or bootstrap)
                const playerMap = new Map<string, { x: number; y: number }>()
                const f = store.getFrameAtTime(targetTime >= 0 ? targetTime : 0)
                if (f && f.players) {
                  const trailFlipped = pitchFlipped !== isSourceRotated(f)
                  for (const p of f.players) {
                    const pRawX = trailFlipped ? -p.x : p.x
                    const pRawY = trailFlipped ? -p.y : p.y
                    const px = (pRawX + 52.5 + PADDING_METERS) * ppm
                    const py = (-pRawY + 34 + PADDING_METERS) * ppm
                    playerMap.set(`${p.teamId}-${p.playerId}`, { x: px, y: py })
                  }
                }
                indexedTrailFrames.push(playerMap)
              }
            }
          }

          frame.players.forEach(player => {
            const id = `player-${player.teamId}-${player.playerId}`

            processedIds.add(id)

            let node = nodesRef.current.get(id) as Konva.Group | undefined

            // Transform coordinates using helper
            const pt = toCanvasCoords(player.x, player.y)
            const x = pt.x
            const y = pt.y
            livePos.set(`${player.teamId}-${player.playerId}`, pt)

            // `side` is three-state. `null` — the dataset never attributed
            // this player to a team — is drawn in the neutral colour and kept
            // out of every two-team construct below: convex hulls, Voronoi,
            // and (via `collectTeamFrames`) the formation. The `isHome`
            // boolean this replaced put all of them in the away team.
            const side = player.side
            const gkId =
              side === 'home'
                ? store.homeGkId
                : side === 'away'
                  ? store.awayGkId
                  : null
            const isGk = isGoalkeeper(player.playerId, side, gkId)

            if (!isGk && side !== null) {
              const ptProjected = pt
              const ptRaw = { x: player.x, y: player.y }
              if (side === 'home') {
                homePoints.push(ptProjected)
                homePointsRaw.push(ptRaw)
              } else {
                awayPoints.push(ptProjected)
                awayPointsRaw.push(ptRaw)
              }
            }

            // Pitch control partitions the pitch between two teams; a cell
            // belonging to neither has no meaning in that model, so an
            // unattributed player is left out of the tessellation entirely.
            if (side !== null) {
              voronoiPlayers.push({
                playerId: player.playerId,
                teamId: player.teamId,
                isHome: side === 'home',
                x,
                y,
              })
            }

            const playerColor =
              side === null
                ? UNATTRIBUTED_PLAYER_COLOR
                : isGk
                  ? side === 'home'
                    ? '#FCA5A5'
                    : '#93C5FD'
                  : side === 'home'
                    ? '#EF4444'
                    : '#3B82F6'
            const playerStrokeColor = isGrass ? 'white' : playerColor
            const jerseyLabel = resolvePitchJerseyLabel(
              jerseyLookupRef.current,
              player
            )

            if (!node) {
              // Create new Group
              node = new Konva.Group({ id })

              const circle = new Konva.Circle({
                name: 'player-marker',
                radius: playerRadius,
                fill: playerColor,
                stroke: playerStrokeColor,
                strokeWidth: 2,
              })

              node.add(circle)

              layer.add(node)
              nodesRef.current.set(id, node)
            } else {
              const circle = node.children?.[0] as Konva.Circle | undefined
              if (circle) {
                circle.radius(playerRadius)
                circle.fill(playerColor)
                circle.stroke(playerStrokeColor)
              }
            }

            let jerseyText = node.findOne('.jersey-label') as
              | Konva.Text
              | undefined
            if (!jerseyText) {
              jerseyText = new Konva.Text({
                name: 'jersey-label',
                align: 'center',
                verticalAlign: 'middle',
                fontFamily: 'Arial',
                fontStyle: 'bold',
                fill: '#111827',
                listening: false,
              })
              node.add(jerseyText)
            }
            jerseyText.position({ x: -playerRadius, y: -playerRadius })
            jerseyText.size({
              width: playerRadius * 2,
              height: playerRadius * 2,
            })
            jerseyText.fontSize(jerseyLabel?.length === 1 ? 10 : 9)
            jerseyText.text(jerseyLabel ?? '')
            jerseyText.visible(jerseyLabel !== null)

            node.visible(true)
            node.position({ x, y })

            // Handle Ghost Mode (Minor Gaps)
            const isGhost = (player as InterpolatedPlayer).isGhost
            node.opacity(isGhost ? 0.3 : 1)

            // 1a. Handle Player Trails/Velocity if enabled.
            // points[0] is the current interpolated dot position (reused from the
            // dot we just placed); points[1..5] are the 5 past samples.
            const points: { x: number; y: number }[] = []
            if (showTrails) {
              points.push({ x, y })
              const key = `${player.teamId}-${player.playerId}`
              for (const playerMap of indexedTrailFrames) {
                const pt = playerMap.get(key)
                if (pt) {
                  points.push(pt)
                }
              }
            }

            let isMoving = false
            if (showTrails && points.length >= 2) {
              const p0 = points[0]
              const pLast = points[points.length - 1]
              if (p0 && pLast) {
                const distMeters =
                  Math.sqrt((p0.x - pLast.x) ** 2 + (p0.y - pLast.y) ** 2) / ppm
                const totalDt = (points.length - 1) * dt
                if (totalDt > 0.001) {
                  const avgSpeed = distMeters / totalDt
                  isMoving = avgSpeed > 0.8
                }
              }
            }

            const trailCirclesToDraw = 5
            const trailIndices = [1, 2, 3, 4, 5]
            for (const i of trailIndices) {
              const circleId = `player-trail-circle-${player.teamId}-${player.playerId}-${i}`
              processedIds.add(circleId)

              let trailNode = nodesRef.current.get(circleId) as
                | Konva.Circle
                | undefined
              const pt = points[i]

              if (showTrails && pt && isMoving) {
                const radius =
                  playerRadius * (1 - i / (trailCirclesToDraw + 1)) * 0.8
                const opacity = 0.5 * (1 - i / (trailCirclesToDraw + 1))

                if (!trailNode) {
                  trailNode = new Konva.Circle({
                    id: circleId,
                    fill: playerColor,
                    radius,
                    opacity,
                    listen: false,
                  })
                  layer.add(trailNode)
                  nodesRef.current.set(circleId, trailNode)
                  trailNode.moveToBottom() // z-order set once; other overlays re-sink below it
                } else {
                  trailNode.radius(radius)
                  trailNode.fill(playerColor)
                  trailNode.opacity(opacity)
                }
                trailNode.position({ x: pt.x, y: pt.y })
                trailNode.visible(true)
              } else {
                if (trailNode) {
                  trailNode.visible(false)
                }
              }
            }

            // 1b. Render Instantaneous Velocity Arrow
            const arrowId = `player-trail-arrow-${player.teamId}-${player.playerId}`
            processedIds.add(arrowId)
            let arrowNode = nodesRef.current.get(arrowId) as
              | Konva.Arrow
              | undefined

            if (showTrails && isMoving && points.length >= 2) {
              const p0 = points[0]
              const p1 = points[1]

              if (p0 && p1) {
                const dx = p0.x - p1.x
                const dy = p0.y - p1.y

                const dist = Math.sqrt(dx * dx + dy * dy)
                if (dist > 0.001) {
                  const ux = dx / dist
                  const uy = dy / dist

                  const speed = dist / ppm / dt // m/s
                  const arrowLength = Math.min(6.0, speed * 0.4) * ppm

                  // Start arrow just outside player circle's outer stroke ring
                  const startOffset = playerRadius + 3.5
                  const startX = p0.x + ux * startOffset
                  const startY = p0.y + uy * startOffset
                  const endX = p0.x + ux * (startOffset + arrowLength)
                  const endY = p0.y + uy * (startOffset + arrowLength)

                  if (!arrowNode) {
                    arrowNode = new Konva.Arrow({
                      id: arrowId,
                      points: [startX, startY, endX, endY],
                      pointerLength: Math.max(5, 0.4 * ppm),
                      pointerWidth: Math.max(4, 0.3 * ppm),
                      fill: playerColor,
                      stroke: playerColor,
                      strokeWidth: Math.max(1.5, 0.12 * ppm),
                      opacity: 0.85,
                      listening: false,
                    })
                    layer.add(arrowNode)
                    nodesRef.current.set(arrowId, arrowNode)
                    arrowNode.moveToBottom() // z-order set once; other overlays re-sink below it
                  } else {
                    arrowNode.points([startX, startY, endX, endY])
                    arrowNode.pointerLength(Math.max(5, 0.4 * ppm))
                    arrowNode.pointerWidth(Math.max(4, 0.3 * ppm))
                    arrowNode.strokeWidth(Math.max(1.5, 0.12 * ppm))
                    arrowNode.fill(playerColor)
                    arrowNode.stroke(playerColor)
                  }
                  arrowNode.visible(true)
                } else {
                  if (arrowNode) arrowNode.visible(false)
                }
              } else {
                if (arrowNode) arrowNode.visible(false)
              }
            } else {
              if (arrowNode) arrowNode.visible(false)
            }
          })

          // 2. Render Ball
          if (frame.ball) {
            const id = 'ball'
            processedIds.add(id)

            let node = nodesRef.current.get(id) as Konva.Group | undefined

            // Ball coordinates using helper
            const pt = toCanvasCoords(frame.ball.x, frame.ball.y)
            const x = pt.x
            const y = pt.y

            const ballRadius = 0.55 * ppm

            if (!node) {
              node = new Konva.Group({ id })

              const circle = new Konva.Circle({
                radius: ballRadius,
                fill: '#FACC15', // Yellow-400
                stroke: 'black',
                strokeWidth: 1,
              })

              node.add(circle)
              layer.add(node)
              nodesRef.current.set(id, node)
            } else {
              const circle = node.children?.[0] as Konva.Circle | undefined
              if (circle) {
                circle.radius(ballRadius)
              }
            }

            node.visible(true)
            node.position({ x, y })
            node.moveToTop() // Keep ball consistently on top
          }

          // 3. Render Convex Hulls
          const showConvexHull = store.showConvexHull
          const showVoronoi = store.showVoronoi

          // Compute each team's convex hull at most ONCE per frame
          let homeArea = 0
          let awayArea = 0
          let homeHullPixel: { x: number; y: number }[] | null = null
          let awayHullPixel: { x: number; y: number }[] | null = null
          if (showConvexHull) {
            if (homePointsRaw.length >= 3) {
              const hullRaw = computeConvexHull(homePointsRaw)
              homeArea = computePolygonArea(hullRaw)
              homeHullPixel = hullRaw.map(p => toCanvasCoords(p.x, p.y))
            }
            if (awayPointsRaw.length >= 3) {
              const hullRaw = computeConvexHull(awayPointsRaw)
              awayArea = computePolygonArea(hullRaw)
              awayHullPixel = hullRaw.map(p => toCanvasCoords(p.x, p.y))
            }
          }

          const updateHull = (
            hullId: string,
            hullPixel: { x: number; y: number }[] | null,
            strokeColor: string,
            fillColor: string
          ) => {
            let node = nodesRef.current.get(hullId) as Konva.Line | undefined

            if (showConvexHull && hullPixel && hullPixel.length >= 3) {
              const flatPoints = hullPixel.flatMap(p => [p.x, p.y])

              if (!node) {
                node = new Konva.Line({
                  id: hullId,
                  stroke: strokeColor,
                  strokeWidth: 1.5,
                  fill: fillColor,
                  closed: true,
                })
                layer.add(node)
                nodesRef.current.set(hullId, node)
              }

              node.points(flatPoints)
              node.visible(true)
              node.moveToBottom() // Keep below players
              return
            }

            if (node) {
              node.visible(false)
            }
          }

          let areaTextNode = nodesRef.current.get('area-text') as
            | Konva.Text
            | undefined
          if (
            showConvexHull &&
            (homePointsRaw.length >= 3 || awayPointsRaw.length >= 3)
          ) {
            const text = pitchAreaComparisonText(
              homePointsRaw.length >= 3 ? homeArea : null,
              awayPointsRaw.length >= 3 ? awayArea : null
            )
            const textY = (PADDING_METERS / 2) * ppm - 6

            if (!areaTextNode) {
              areaTextNode = new Konva.Text({
                id: 'area-text',
                x: 0,
                y: textY,
                width: width,
                align: 'center',
                text: text,
                fontSize: Math.max(10, Math.round(0.32 * ppm)),
                fontStyle: 'bold',
                fill: '#27272A',
                listen: false,
              })
              layer.add(areaTextNode)
              nodesRef.current.set('area-text', areaTextNode)
            } else {
              areaTextNode.text(text)
              areaTextNode.y(textY)
              areaTextNode.width(width)
              areaTextNode.fontSize(Math.max(10, Math.round(0.32 * ppm)))
              areaTextNode.visible(true)
            }
            areaTextNode.moveToBottom()
          } else {
            if (areaTextNode) {
              areaTextNode.visible(false)
            }
          }

          // Calculate overall bounds of all field players from both teams
          let overallMinX = 0
          let overallMaxX = width
          let overallMinY = 0
          let overallMaxY = height
          const allPoints = [...homePoints, ...awayPoints]
          if (allPoints.length >= 2) {
            let minX = Infinity
            let maxX = -Infinity
            let minY = Infinity
            let maxY = -Infinity
            for (const p of allPoints) {
              if (p.x < minX) minX = p.x
              if (p.x > maxX) maxX = p.x
              if (p.y < minY) minY = p.y
              if (p.y > maxY) maxY = p.y
            }
            overallMinX = minX
            overallMaxX = maxX
            overallMinY = minY
            overallMaxY = maxY
          }

          const overallBounds = {
            minX: overallMinX,
            maxX: overallMaxX,
            minY: overallMinY,
            maxY: overallMaxY,
          }

          // 3b. Render team dimensions (length and width) using reusable cached Konva Line/Text nodes
          const updateTeamDimensions = (
            teamId: string,
            points: { x: number; y: number }[],
            isLeftToRight: boolean,
            color: string,
            bounds: { minX: number; maxX: number; minY: number; maxY: number }
          ) => {
            const widthLineId = `${teamId}-dims-width-line`
            const widthTextId = `${teamId}-dims-width-text`
            const lengthLineId = `${teamId}-dims-length-line`
            const lengthTextId = `${teamId}-dims-length-text`

            let wLine = nodesRef.current.get(widthLineId) as
              | Konva.Line
              | undefined
            let wText = nodesRef.current.get(widthTextId) as
              | Konva.Text
              | undefined
            let lLine = nodesRef.current.get(lengthLineId) as
              | Konva.Line
              | undefined
            let lText = nodesRef.current.get(lengthTextId) as
              | Konva.Text
              | undefined

            if (showConvexHull && points.length >= 2) {
              let teamMinX = Infinity
              let teamMaxX = -Infinity
              let teamMinY = Infinity
              let teamMaxY = -Infinity

              for (const p of points) {
                if (p.x < teamMinX) teamMinX = p.x
                if (p.x > teamMaxX) teamMaxX = p.x
                if (p.y < teamMinY) teamMinY = p.y
                if (p.y > teamMaxY) teamMaxY = p.y
              }

              const L_meters = (teamMaxX - teamMinX) / ppm
              const W_meters = (teamMaxY - teamMinY) / ppm

              const offsetPx = 15
              const tickSize = 4
              const fontSize = Math.max(9, Math.round(0.28 * ppm))

              // Width Indicator (Vertical Line with Ticks as a single composite Konva.Line)
              const xLine = isLeftToRight
                ? bounds.minX - offsetPx
                : bounds.maxX + offsetPx

              const widthPoints = [
                xLine - tickSize,
                teamMinY,
                xLine + tickSize,
                teamMinY,
                xLine,
                teamMinY,
                xLine,
                teamMaxY,
                xLine - tickSize,
                teamMaxY,
                xLine + tickSize,
                teamMaxY,
              ]

              if (!wLine) {
                wLine = new Konva.Line({
                  id: widthLineId,
                  stroke: color,
                  strokeWidth: 1,
                  opacity: 0.8,
                })
                layer.add(wLine)
                nodesRef.current.set(widthLineId, wLine)
              }
              wLine.points(widthPoints)
              wLine.visible(true)
              wLine.moveToBottom()

              // Width Text
              const wTextX = isLeftToRight ? xLine - 105 : xLine + 5
              const wTextY = (teamMinY + teamMaxY) / 2 - fontSize / 2
              if (!wText) {
                wText = new Konva.Text({
                  id: widthTextId,
                  align: isLeftToRight ? 'right' : 'left',
                  fontStyle: 'bold',
                  fill: color,
                })
                layer.add(wText)
                nodesRef.current.set(widthTextId, wText)
              }
              wText.position({ x: wTextX, y: wTextY })
              wText.width(100)
              wText.text(pitchWidthText(W_meters))
              wText.fontSize(fontSize)
              wText.visible(true)
              wText.moveToBottom()

              // Length Indicator (Horizontal Line with Ticks as a single composite Konva.Line)
              const yLine = isLeftToRight
                ? bounds.maxY + offsetPx
                : bounds.minY - offsetPx

              const lengthPoints = [
                teamMinX,
                yLine - tickSize,
                teamMinX,
                yLine + tickSize,
                teamMinX,
                yLine,
                teamMaxX,
                yLine,
                teamMaxX,
                yLine - tickSize,
                teamMaxX,
                yLine + tickSize,
              ]

              if (!lLine) {
                lLine = new Konva.Line({
                  id: lengthLineId,
                  stroke: color,
                  strokeWidth: 1,
                  opacity: 0.8,
                })
                layer.add(lLine)
                nodesRef.current.set(lengthLineId, lLine)
              }
              lLine.points(lengthPoints)
              lLine.visible(true)
              lLine.moveToBottom()

              // Length Text
              const lTextX = (teamMinX + teamMaxX) / 2 - 50
              const lTextY = isLeftToRight ? yLine + 5 : yLine - fontSize - 5
              if (!lText) {
                lText = new Konva.Text({
                  id: lengthTextId,
                  align: 'center',
                  fontStyle: 'bold',
                  fill: color,
                })
                layer.add(lText)
                nodesRef.current.set(lengthTextId, lText)
              }
              lText.position({ x: lTextX, y: lTextY })
              lText.width(100)
              lText.text(pitchLengthText(L_meters))
              lText.fontSize(fontSize)
              lText.visible(true)
              lText.moveToBottom()
            } else {
              if (wLine) wLine.visible(false)
              if (wText) wText.visible(false)
              if (lLine) lLine.visible(false)
              if (lText) lText.visible(false)
            }
          }

          updateTeamDimensions(
            'home',
            homePoints,
            !isFlipped,
            '#EF4444',
            overallBounds
          )
          updateTeamDimensions(
            'away',
            awayPoints,
            isFlipped,
            '#3B82F6',
            overallBounds
          )

          // 3c. Render Convex Hulls (using the once-per-frame precomputed hulls)
          updateHull(
            'home-hull',
            homeHullPixel,
            '#EF4444',
            'rgba(239, 68, 68, 0.15)'
          )
          updateHull(
            'away-hull',
            awayHullPixel,
            '#3B82F6',
            'rgba(59, 130, 246, 0.15)'
          )

          // 3d. Render Voronoi Diagram
          const processedVoronoiIds = new Set<string>()
          if (showVoronoi && voronoiPlayers.length > 0) {
            const pitchBounds = {
              minX: PADDING_METERS * ppm,
              maxX: (PADDING_METERS + 105) * ppm,
              minY: PADDING_METERS * ppm,
              maxY: (PADDING_METERS + 68) * ppm,
            }
            const cells = computeVoronoi(voronoiPlayers, pitchBounds)
            for (const cell of cells) {
              const cellId = `voronoi-cell-${cell.teamId}-${cell.playerId}`
              processedVoronoiIds.add(cellId)

              let node = nodesRef.current.get(cellId) as Konva.Line | undefined
              const flatPoints = cell.polygon.flatMap(p => [p.x, p.y])

              if (flatPoints.length >= 6) {
                if (!node) {
                  node = new Konva.Line({
                    id: cellId,
                    stroke: 'rgba(0, 0, 0, 0.4)',
                    strokeWidth: 1.5,
                    fill: cell.isHome
                      ? 'rgba(239, 68, 68, 0.15)'
                      : 'rgba(59, 130, 246, 0.15)',
                    closed: true,
                  })
                  layer.add(node)
                  nodesRef.current.set(cellId, node)
                }
                node.points(flatPoints)
                node.visible(true)
                node.moveToBottom()
              } else {
                if (node) {
                  node.visible(false)
                }
              }
            }
          }

          // Hide unused Voronoi cell nodes
          nodesRef.current.forEach((node, id) => {
            if (
              id.startsWith('voronoi-cell-') &&
              !processedVoronoiIds.has(id)
            ) {
              node.visible(false)
            }
          })

          // 3e. Formation overlay: lines connect the LIVE players, grouped into the
          // detected formation's lines via per-frame role assignment, so they track
          // and deform with the players in real time. An optional anchor overlay
          // renders the window-averaged 2D role slots.
          const formationProcessed = new Set<string>()

          const teamColors: Record<string, string> = {
            home: '#EF4444',
            away: '#3B82F6',
          }

          if (showFormation && formationResult && deadBallOpacity > 0) {
            for (const team of [formationResult.home, formationResult.away]) {
              if (!team) continue
              const color = teamColors[team.teamId] ?? '#22C55E'

              // Optional window-averaged 2D role anchor rings & average line links.
              if (showFormationAnchors && team.anchors.length > 0) {
                const anchorsByLine = new Map<
                  number,
                  { x: number; y: number }[]
                >()
                team.anchors.forEach((anchor, idx) => {
                  const pt = toCanvasCoords(anchor.x, anchor.y)
                  const ringId = `formation-${team.teamId}-anchor-${idx}`
                  formationProcessed.add(ringId)
                  let ring = nodesRef.current.get(ringId) as
                    | Konva.Circle
                    | undefined
                  const ringRadius = Math.max(4, playerRadius * 0.62)
                  if (!ring) {
                    ring = new Konva.Circle({
                      id: ringId,
                      radius: ringRadius,
                      stroke: color,
                      strokeWidth: 1.5,
                      dash: [3, 3],
                      listening: false,
                    })
                    layer.add(ring)
                    nodesRef.current.set(ringId, ring)
                  }
                  ring.radius(ringRadius)
                  ring.stroke(color)
                  ring.position(pt)
                  ring.opacity(0.5 * deadBallOpacity)
                  ring.visible(true)
                  ring.moveToBottom()

                  const linePts = anchorsByLine.get(anchor.line) ?? []
                  linePts.push(pt)
                  anchorsByLine.set(anchor.line, linePts)
                })

                for (const [lineIdx, pts] of anchorsByLine) {
                  if (pts.length < 2) continue
                  const anchorConnId = `formation-${team.teamId}-anchor-conn-${lineIdx}`
                  formationProcessed.add(anchorConnId)
                  let anchorConn = nodesRef.current.get(anchorConnId) as
                    | Konva.Line
                    | undefined
                  const ordered = [...pts].sort((a, b) => a.y - b.y)
                  if (!anchorConn) {
                    anchorConn = new Konva.Line({
                      id: anchorConnId,
                      stroke: color,
                      strokeWidth: 1.25,
                      dash: [3, 4],
                      listening: false,
                    })
                    layer.add(anchorConn)
                    nodesRef.current.set(anchorConnId, anchorConn)
                  }
                  anchorConn.points(ordered.flatMap(p => [p.x, p.y]))
                  anchorConn.opacity(0.28 * deadBallOpacity)
                  anchorConn.visible(true)
                  anchorConn.moveToBottom()
                }
              }

              // Live outfield players: data coords drive the assignment, pixel
              // coords (already flipped) drive the drawing. Both arrays are pushed
              // in lockstep in the player loop above, so indices line up.
              const dataPts =
                team.side === 'home' ? homePointsRaw : awayPointsRaw
              const pixelPts = team.side === 'home' ? homePoints : awayPoints
              if (dataPts.length >= 2) {
                const lineOf = assignPlayersToLines(
                  team.anchors,
                  dataPts,
                  team.side
                )

                // Group the live pixel positions by assigned line.
                const byLine = new Map<number, { x: number; y: number }[]>()
                for (let i = 0; i < pixelPts.length; i++) {
                  const px = pixelPts[i]
                  const li = lineOf[i]
                  if (!px || li === undefined) continue
                  const arr = byLine.get(li) ?? []
                  arr.push(px)
                  byLine.set(li, arr)
                }

                for (const [lineIdx, pts] of byLine) {
                  if (pts.length < 2) continue

                  const connId = `formation-${team.teamId}-conn-${lineIdx}`
                  formationProcessed.add(connId)
                  let conn = nodesRef.current.get(connId) as
                    | Konva.Line
                    | undefined
                  // Order players across the line (top→bottom of the pitch).
                  const ordered = [...pts].sort((a, b) => a.y - b.y)
                  if (!conn) {
                    conn = new Konva.Line({
                      id: connId,
                      stroke: color,
                      strokeWidth: 2.5,
                      opacity: 0.7,
                      dash: [8, 5],
                      listening: false,
                    })
                    layer.add(conn)
                    nodesRef.current.set(connId, conn)
                  }
                  conn.points(ordered.flatMap(p => [p.x, p.y]))
                  conn.opacity(0.7 * deadBallOpacity)
                  conn.visible(true)
                  conn.moveToBottom()
                }
              }

              // Label sits in the margin above the pitch, over the team's own half:
              // home left / away right, but mirrored when the pitch is flipped.
              const labelId = `formation-${team.teamId}-label`
              formationProcessed.add(labelId)
              const labelText = pitchFormationLabelText(
                team.label,
                team.confidence,
                team.phase
              )
              const fontSize = Math.max(11, Math.round(0.32 * ppm))
              let label = nodesRef.current.get(labelId) as
                | Konva.Text
                | undefined
              if (!label) {
                label = new Konva.Text({
                  id: labelId,
                  text: labelText,
                  fontSize,
                  fontStyle: 'bold',
                  fill: color,
                  listening: false,
                })
                layer.add(label)
                nodesRef.current.set(labelId, label)
              }
              label.text(labelText)
              label.fontSize(fontSize)
              label.opacity(deadBallOpacity)
              // Vertically centre inside the top padding band (outside the pitch).
              const labelY = Math.max(1, (PADDING_METERS * ppm - fontSize) / 2)
              const onLeft = (team.side === 'home') !== isFlipped
              if (onLeft) {
                label.align('left')
                label.width(width / 2)
                label.position({ x: 6, y: labelY })
              } else {
                label.align('right')
                label.width(width / 2 - 6)
                label.position({ x: width / 2, y: labelY })
              }
              label.visible(true)
            }
          }

          // Hide unused formation nodes (also handles the toggle-off case).
          nodesRef.current.forEach((node, id) => {
            if (id.startsWith('formation-') && !formationProcessed.has(id)) {
              node.visible(false)
            }
          })

          // Render Marking Network
          const processedMarkingIds = new Set<string>()
          if (showMarking && markingResult && deadBallOpacity > 0) {
            const defTeamIsHome = markingResult.defendingTeamId === 'home'
            const defendingColor = defTeamIsHome ? '#EF4444' : '#3B82F6'

            for (const a of markingResult.assignments) {
              // Prefer the live interpolated dot position; fall back to the cached
              // data-frame coordinate only if the dot is missing this frame.
              const defLive = livePos.get(`${a.defenderTeamId}-${a.defenderId}`)
              const defX =
                defLive?.x ??
                ((isFlipped ? -a.defenderX : a.defenderX) +
                  52.5 +
                  PADDING_METERS) *
                  ppm
              const defY =
                defLive?.y ??
                (-(isFlipped ? -a.defenderY : a.defenderY) +
                  34 +
                  PADDING_METERS) *
                  ppm

              const lineId = `marking-line-${a.defenderId}`
              const haloId = `marking-halo-${a.defenderId}`

              let lineNode = nodesRef.current.get(lineId) as
                | Konva.Line
                | undefined
              let haloNode = nodesRef.current.get(haloId) as
                | Konva.Circle
                | undefined

              if (a.type === 'man' && a.attackerId !== null) {
                processedMarkingIds.add(lineId)
                processedMarkingIds.add(haloId)

                const atkLive = livePos.get(
                  `${a.attackerTeamId}-${a.attackerId}`
                )
                const atkX =
                  atkLive?.x ??
                  ((isFlipped ? -a.attackerX : a.attackerX) +
                    52.5 +
                    PADDING_METERS) *
                    ppm
                const atkY =
                  atkLive?.y ??
                  (-(isFlipped ? -a.attackerY : a.attackerY) +
                    34 +
                    PADDING_METERS) *
                    ppm

                // Draw solid line
                if (!lineNode) {
                  lineNode = new Konva.Line({
                    id: lineId,
                    stroke: defendingColor,
                    strokeWidth: Math.max(1.5, 0.12 * ppm),
                    opacity: 0.65 * deadBallOpacity,
                    listening: false,
                  })
                  layer.add(lineNode)
                  nodesRef.current.set(lineId, lineNode)
                  lineNode.moveToBottom() // z-order set once, not per frame
                } else {
                  lineNode.stroke(defendingColor)
                  lineNode.strokeWidth(Math.max(1.5, 0.12 * ppm))
                  lineNode.opacity(0.65 * deadBallOpacity)
                }
                lineNode.points([defX, defY, atkX, atkY])
                lineNode.visible(true)

                // Draw solid halo
                const haloRadius = playerRadius * 1.5
                if (!haloNode) {
                  haloNode = new Konva.Circle({
                    id: haloId,
                    radius: haloRadius,
                    fill: defendingColor,
                    opacity: 0.2 * deadBallOpacity,
                    listening: false,
                  })
                  layer.add(haloNode)
                  nodesRef.current.set(haloId, haloNode)
                  haloNode.moveToBottom() // z-order set once, not per frame
                } else {
                  haloNode.radius(haloRadius)
                  haloNode.fill(defendingColor)
                  haloNode.stroke(null)
                  haloNode.dash(null)
                  haloNode.opacity(0.2 * deadBallOpacity)
                }
                haloNode.position({ x: defX, y: defY })
                haloNode.visible(true)
              } else if (a.type === 'zonal') {
                processedMarkingIds.add(haloId)

                // Draw dashed halo (no line)
                const haloRadius = playerRadius * 1.6
                if (!haloNode) {
                  haloNode = new Konva.Circle({
                    id: haloId,
                    radius: haloRadius,
                    stroke: defendingColor,
                    strokeWidth: 1.5,
                    dash: [4, 4],
                    opacity: 0.55 * deadBallOpacity,
                    listening: false,
                  })
                  layer.add(haloNode)
                  nodesRef.current.set(haloId, haloNode)
                  haloNode.moveToBottom() // z-order set once, not per frame
                } else {
                  haloNode.radius(haloRadius)
                  haloNode.fill(null)
                  haloNode.stroke(defendingColor)
                  haloNode.strokeWidth(1.5)
                  haloNode.dash([4, 4])
                  haloNode.opacity(0.55 * deadBallOpacity)
                }
                haloNode.position({ x: defX, y: defY })
                haloNode.visible(true)
              }
            }
          }

          // Hide unused marking nodes
          nodesRef.current.forEach((node, id) => {
            if (id.startsWith('marking-') && !processedMarkingIds.has(id)) {
              node.visible(false)
            }
          })

          // 5. Team Center X indicators (below pitch bottom line)
          {
            const showTeamCenter = store.showTeamCenter
            const pitchBottomY = (PADDING_METERS + 68) * ppm
            const indicatorY = pitchBottomY + 2.35 * ppm
            const indicatorRadius = 1.0 * ppm

            const teams = [
              {
                id: 'team-center-home',
                points: homePoints,
                color: '#EF4444',
              },
              {
                id: 'team-center-away',
                points: awayPoints,
                color: '#3B82F6',
              },
            ]

            for (const team of teams) {
              processedIds.add(team.id)
              let node = nodesRef.current.get(team.id) as
                | Konva.RegularPolygon
                | undefined

              if (showTeamCenter && team.points.length > 0) {
                const avgX =
                  team.points.reduce((sum, p) => sum + p.x, 0) /
                  team.points.length

                if (!node) {
                  node = new Konva.RegularPolygon({
                    id: team.id,
                    sides: 3,
                    radius: indicatorRadius,
                    fill: team.color,
                    strokeWidth: 0,
                    opacity: 0.95,
                  })
                  layer.add(node)
                  nodesRef.current.set(team.id, node)
                } else {
                  node.fill(team.color)
                  node.radius(indicatorRadius)
                  node.strokeWidth(0)
                }
                node.position({ x: avgX, y: indicatorY })
                node.visible(true)
                node.moveToTop()
              } else {
                if (node) node.visible(false)
              }
            }
          }

          // 6. Hide missing players
          nodesRef.current.forEach((node, id) => {
            if (
              id !== 'home-hull' &&
              id !== 'away-hull' &&
              !id.endsWith('-dims-width-line') &&
              !id.endsWith('-dims-width-text') &&
              !id.endsWith('-dims-length-line') &&
              !id.endsWith('-dims-length-text') &&
              id !== 'area-text' &&
              !id.startsWith('voronoi-cell-') &&
              !id.startsWith('formation-') &&
              !id.startsWith('marking-') &&
              !id.startsWith('team-center-') &&
              !processedIds.has(id)
            ) {
              node.visible(false)
            }
          })

          // Cache parameters for next tick
          lastRenderTimeRef.current = currentTime
          lastFlippedRef.current = pitchFlipped
          lastShowTrailsRef.current = showTrails
          lastShowVoronoiRef.current = showVoronoi
          lastShowConvexHullRef.current = showConvexHull
          lastShowMarkingRef.current = showMarking
          lastShowFormationRef.current = showFormation
          lastShowFormationAnchorsRef.current = showFormationAnchors
          lastShowTeamCenterRef.current = showTeamCenter

          if (showTrails) {
            historyQueueRef.current.push({
              time: currentTime,
              positions: new Map(livePos),
            })
            // Keep up to 0.6 seconds of history
            historyQueueRef.current = historyQueueRef.current.filter(
              item =>
                currentTime - item.time <= 0.6 &&
                currentTime - item.time >= -0.05
            )
          }

          // Export renders directly into a detached canvas below, so scheduling
          // a live-layer repaint for every generated frame is unnecessary.
          if (overrideTime === undefined) layer.batchDraw()
          else layer.draw()
        } catch (err) {
          console.error('PitchCanvas Update Error:', err)
        }
      }

      updateFrameRef.current = updateFrame

      // Start Loop. Konva hands the callback a frame object, so the call is
      // wrapped rather than passed straight through — otherwise that object
      // would arrive as `updateFrame`'s override argument.
      const layer = layerRef.current
      if (layer) {
        const anim = new Konva.Animation(() => updateFrame(), layer)
        animationRef.current = anim
        anim.start()
        return () => {
          anim.stop()
          animationRef.current = null
        }
      }
    }, [width, height])

    useEffect(() => {
      jerseyLookupRef.current = buildPitchJerseyLookup(providerAnalysis)
      // Provider replacement can happen while playback is paused. Invalidate
      // the fast-path guard and refresh the existing imperative marker nodes.
      invalidateFastPath()
      updateFrameRef.current?.()
    }, [providerAnalysis])

    useEffect(() => {
      // A paused video has no new playhead time to break the fast-path guard.
      // Once its asynchronously loaded window arrives, draw that time again.
      invalidateFastPath()
      updateFrameRef.current?.()
    }, [residentFrames])

    useEffect(() => {
      invalidateFastPath()
      updateFrameRef.current?.()
    }, [activeI18n.resolvedLanguage])

    useEffect(() => {
      appearanceRef.current = appearance
      const stroke = appearance === 'grass' ? undefined : 'white'
      for (const id of ['team-center-home', 'team-center-away']) {
        const node = nodesRef.current.get(id) as
          | Konva.RegularPolygon
          | undefined
        if (node) {
          node.stroke(stroke)
          node.strokeWidth(appearance === 'grass' ? 0 : 2)
        }
      }
      layerRef.current?.batchDraw()
      // The team-center markers are patched above, but the player stroke colour
      // (`isGrass ? undefined : 'white'`) is only applied inside `updateFrame` —
      // which the guard would skip while paused.
      invalidateFastPath()
      updateFrameRef.current?.()
    }, [appearance])

    useEffect(() => {
      // Manually trigger a frame update and redraw when the current frame changes (e.g. seeking while paused)
      if (updateFrameRef.current) {
        updateFrameRef.current()
      }
    }, [currentFrame])

    return (
      <div
        ref={containerRef}
        className="w-full h-full flex items-center justify-center bg-workspace"
      >
        <Stage width={width} height={height}>
          <Layer listening={false}>
            <PitchSurface width={width} height={height} palette={palette} />
            <PitchMarkings
              width={width}
              height={height}
              showTeamCenter={showTeamCenter}
              palette={palette}
            />
          </Layer>
          {/* Imperative Layer */}
          <Layer ref={layerRef} />
        </Stage>
      </div>
    )
  }
)

/**
 * Renders only the static pitch surface. The live tracking layer is separate,
 * so changing appearance never restarts its animation loop.
 */
function PitchSurface({
  width,
  height,
  palette,
}: {
  width: number
  height: number
  palette: PitchPalette
}) {
  const ppm = width / PITCH_LENGTH_WITH_PADDING
  return (
    <>
      <Rect width={width} height={height} fill={palette.outer} />
      <Rect
        x={PADDING_METERS * ppm}
        y={PADDING_METERS * ppm}
        width={105 * ppm}
        height={68 * ppm}
        fill={palette.field}
      />
    </>
  )
}

/**
 * Pitch field markings (Detailed)
 */
function PitchMarkings({
  width,
  showTeamCenter,
  palette,
}: {
  width: number
  height: number
  showTeamCenter?: boolean
  palette: PitchPalette
}) {
  const lineColor = palette.primaryLine
  const lineWidth = Math.max(2, width * 0.005)

  const ppm = width / PITCH_LENGTH_WITH_PADDING
  const pitchWidthMeters = 105
  const pitchHeightMeters = 68

  const pitchW = pitchWidthMeters * ppm
  const pitchH = pitchHeightMeters * ppm

  const centerX = pitchW / 2
  const centerY = pitchH / 2

  const centerCircleRadius = 9.15 * ppm
  const centerSpotRadius = 0.3 * ppm

  const goalAreaDepth = 5.5 * ppm
  const goalAreaWidth = 18.32 * ppm
  const goalAreaY = (pitchH - goalAreaWidth) / 2

  const penaltyAreaDepth = 16.5 * ppm
  const penaltyAreaWidth = 40.32 * ppm
  const penaltyAreaY = (pitchH - penaltyAreaWidth) / 2

  const penaltySpotDist = 11 * ppm
  const penaltySpotRadius = 0.3 * ppm
  const penaltyArcRadius = 9.15 * ppm

  const arcAngle = ((Math.acos(5.5 / 9.15) * 180) / Math.PI) * 2
  const startAngleOffset = arcAngle / 2

  const cornerRadius = 1 * ppm

  // Bundle the geometry so the two <PenaltyBox> calls below don't duplicate
  // 14 props each. `side` is the only thing that differs.
  const penaltyBoxGeom = {
    width: pitchW,
    centerY,
    penaltyAreaY,
    penaltyAreaDepth,
    penaltyAreaWidth,
    goalAreaY,
    goalAreaDepth,
    goalAreaWidth,
    penaltySpotDist,
    penaltySpotRadius,
    penaltyArcRadius,
    arcAngle,
    startAngleOffset,
    lineColor,
    lineWidth,
  }

  return (
    <Group x={PADDING_METERS * ppm} y={PADDING_METERS * ppm}>
      <Rect
        x={0}
        y={0}
        width={pitchW}
        height={pitchH}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Line
        points={[centerX, 0, centerX, pitchH]}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />

      <Circle
        x={centerX}
        y={centerY}
        radius={centerCircleRadius}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Circle
        x={centerX}
        y={centerY}
        radius={centerSpotRadius}
        fill={lineColor}
      />

      {(['left', 'right'] as const).map(side => (
        <PenaltyBox key={side} side={side} {...penaltyBoxGeom} />
      ))}

      {(['tl', 'tr', 'br', 'bl'] as const).map(corner => (
        <CornerArc
          key={corner}
          corner={corner}
          width={pitchW}
          height={pitchH}
          radius={cornerRadius}
          lineColor={lineColor}
          lineWidth={lineWidth}
        />
      ))}

      {/* Zone division lines at 35m and 70m from left touchline */}
      {showTeamCenter && (
        <>
          <Line
            points={[35 * ppm, 0, 35 * ppm, pitchH]}
            stroke={palette.auxiliaryLine}
            strokeWidth={Math.max(1, lineWidth * 0.6)}
            dash={[6, 4]}
          />
          <Line
            points={[70 * ppm, 0, 70 * ppm, pitchH]}
            stroke={palette.auxiliaryLine}
            strokeWidth={Math.max(1, lineWidth * 0.6)}
            dash={[6, 4]}
          />
        </>
      )}
    </Group>
  )
}

/** One half (left or right) of the pitch's penalty box, goal box, penalty
 *  spot, and penalty arc. The right half mirrors the left around `width/2`,
 *  with the arc rotation flipped by 180° so it opens toward the centre. */
function PenaltyBox({
  side,
  width,
  centerY,
  penaltyAreaY,
  penaltyAreaDepth,
  penaltyAreaWidth,
  goalAreaY,
  goalAreaDepth,
  goalAreaWidth,
  penaltySpotDist,
  penaltySpotRadius,
  penaltyArcRadius,
  arcAngle,
  startAngleOffset,
  lineColor,
  lineWidth,
}: {
  side: 'left' | 'right'
  width: number
  centerY: number
  penaltyAreaY: number
  penaltyAreaDepth: number
  penaltyAreaWidth: number
  goalAreaY: number
  goalAreaDepth: number
  goalAreaWidth: number
  penaltySpotDist: number
  penaltySpotRadius: number
  penaltyArcRadius: number
  arcAngle: number
  startAngleOffset: number
  lineColor: string
  lineWidth: number
}) {
  const isLeft = side === 'left'
  const penaltyAreaX = isLeft ? 0 : width - penaltyAreaDepth
  const goalAreaX = isLeft ? 0 : width - goalAreaDepth
  const spotX = isLeft ? penaltySpotDist : width - penaltySpotDist
  const arcRotation = isLeft ? -startAngleOffset : 180 - startAngleOffset

  return (
    <>
      <Rect
        x={penaltyAreaX}
        y={penaltyAreaY}
        width={penaltyAreaDepth}
        height={penaltyAreaWidth}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Rect
        x={goalAreaX}
        y={goalAreaY}
        width={goalAreaDepth}
        height={goalAreaWidth}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Circle
        x={spotX}
        y={centerY}
        radius={penaltySpotRadius}
        fill={lineColor}
      />
      <Arc
        x={spotX}
        y={centerY}
        innerRadius={penaltyArcRadius}
        outerRadius={penaltyArcRadius}
        angle={arcAngle}
        rotation={arcRotation}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
    </>
  )
}

/** Quarter-circle arc at one corner. Rotation increments 90° clockwise from
 *  top-left so the open quadrant always faces the pitch interior. */
function CornerArc({
  corner,
  width,
  height,
  radius,
  lineColor,
  lineWidth,
}: {
  corner: 'tl' | 'tr' | 'br' | 'bl'
  width: number
  height: number
  radius: number
  lineColor: string
  lineWidth: number
}) {
  const positions = {
    tl: { x: 0, y: 0, rotation: 0 },
    tr: { x: width, y: 0, rotation: 90 },
    br: { x: width, y: height, rotation: 180 },
    bl: { x: 0, y: height, rotation: 270 },
  }
  const { x, y, rotation } = positions[corner]
  return (
    <Arc
      x={x}
      y={y}
      innerRadius={radius}
      outerRadius={radius}
      angle={90}
      rotation={rotation}
      stroke={lineColor}
      strokeWidth={lineWidth}
    />
  )
}
