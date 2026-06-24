import { useRef, useEffect, useState } from 'react'
import { Stage, Layer, Rect, Line, Circle, Arc, Group } from 'react-konva'
import Konva from 'konva'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import {
  getPitchDimensions,
  PADDING_METERS,
  PITCH_LENGTH_WITH_PADDING,
} from '../utils/coordinates'
import type { InterpolatedPlayer } from '@/features/sync/utils/interpolation'
import type { TrackingFrame } from '@/shared/types'
import { computeConvexHull, computePolygonArea } from '../utils/convexHull'
import { computeVoronoi, type VoronoiInputPlayer } from '../utils/voronoi'
import { assignPlayersToLines, isFrameDead } from '../utils/formation'
import {
  computeMarking,
  createInitialMarkingState,
  type MarkingState,
  type MarkingResult,
  computeDeadBallOpacity,
} from '../utils/marking'

/**
 * PitchCanvas - High-Performance 2D pitch visualization
 * Uses requestAnimationFrame loop and imperative Konva updates
 * to bypass React state cycles for smooth 60fps rendering.
 */
export function PitchCanvas() {
  const containerRef = useRef<HTMLDivElement>(null)
  const layerRef = useRef<Konva.Layer>(null)
  const [dimensions, setDimensions] = useState({ width: 400, height: 260 })

  // Cache for Konva Nodes to avoid repeated creation
  const nodesRef = useRef<Map<string, Konva.Node>>(new Map())

  // Playhead time of the last formation recompute, to throttle the (heavy)
  // sliding-window re-detection as the video plays.
  const lastFormationTimeRef = useRef(-Infinity)

  const markingStateRef = useRef<MarkingState>(createInitialMarkingState())
  // Marking classification is gated to real data-frame changes (not every RAF
  // tick) so the temporal smoothing in computeMarking counts ~40ms frames
  // rather than ~16ms render frames — otherwise man/zonal/free flips far too
  // fast and velocities are computed across noise-level dt. The last result is
  // reused between data frames; rendering still re-projects it every RAF.
  const lastMarkingFrameIdRef = useRef<number | null>(null)
  const lastMarkingResultRef = useRef<MarkingResult | null>(null)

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

    // Observe container resize
    const observer = new ResizeObserver(() => updateSize())
    observer.observe(containerRef.current)

    return () => observer.disconnect()
  }, [])

  const { width, height } = dimensions

  // Animation Loop
  useEffect(() => {
    // Re-create nodes if dimensions change (simple approach)
    // Or just update positions in loop.
    // If we re-create, we clear the layer.
    if (layerRef.current) {
      layerRef.current.destroyChildren()
      nodesRef.current.clear()
      markingStateRef.current = createInitialMarkingState()
      lastMarkingFrameIdRef.current = null
      lastMarkingResultRef.current = null
    }

    const updateFrame = () => {
      const video = document.querySelector('video')
      const currentTime = video ? video.currentTime : 0

      const store = useTrackingStore.getState()
      const frame = store.getFrameAtTime(currentTime)
      const isFlipped = store.pitchFlipped

      const showMarking = store.showMarking
      let markingResult = null
      if (showMarking && frame) {
        // Only re-run classification when the underlying data frame advances;
        // reuse the cached result on intervening render frames.
        if (frame.frameId !== lastMarkingFrameIdRef.current) {
          const { result, nextState } = computeMarking(
            frame,
            markingStateRef.current,
            frame.ball,
            store.homeGkId,
            store.awayGkId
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
      // Throttled by playhead delta and deferred off the RAF frame.
      if (store.showFormation && store.formationWindowSec > 0 && !ballDead) {
        if (Math.abs(currentTime - lastFormationTimeRef.current) > 2) {
          lastFormationTimeRef.current = currentTime
          setTimeout(() => useTrackingStore.getState().recomputeFormation(), 0)
        }
      }

      const layer = layerRef.current
      if (!layer || !frame) {
        return
      }

      // Pre-fetch past frames for player velocity trails (0.50s window, dt = 0.10s).
      // Offset 0 (currentTime) is intentionally skipped: it equals `frame`, which
      // we already interpolated above, so the trail's leading sample reuses each
      // player's current dot position instead of re-running a smoothed lookup.
      const showTrails = store.showTrails
      const dt = 0.1
      const trailFrames: (TrackingFrame | null)[] = []
      if (showTrails) {
        const frameIndices = [1, 2, 3, 4, 5]
        for (const i of frameIndices) {
          const pastTime = currentTime - i * dt
          trailFrames.push(store.getFrameAtTime(pastTime >= 0 ? pastTime : 0))
        }
      }
      const futureFrame = showTrails
        ? store.getFrameAtTime(currentTime + dt)
        : null

      // Debug log (throttled)
      if (Math.random() < 0.01) {
        console.log('PitchCanvas Frame:', {
          t: currentTime,
          ft: frame.timestamp,
          players: frame.players.length,
          nodes: nodesRef.current.size,
        })
      }

      try {
        // 1. Update/Create Players
        const processedIds = new Set<string>()
        // Live (interpolated) projected positions, keyed by `teamId-playerId`,
        // so marking overlays glue to the dots instead of the cached data-frame
        // coordinates baked into the per-data-frame MarkingResult.
        const livePos = new Map<string, { x: number; y: number }>()
        const ppm = width / PITCH_LENGTH_WITH_PADDING // Pixels per meter

        // Scale Radius constant
        const playerRadius = 0.6 * ppm
        // Font size roughly 10px baseline scaled?
        // Keep font size readable, maybe min 10px.

        const homePoints: { x: number; y: number }[] = []
        const homePointsRaw: { x: number; y: number }[] = []
        const awayPoints: { x: number; y: number }[] = []
        const awayPointsRaw: { x: number; y: number }[] = []
        const voronoiPlayers: VoronoiInputPlayer[] = []

        // Pre-index trail frames for O(1) player coordinate lookup
        const indexedTrailFrames: Map<string, { x: number; y: number }>[] = []
        if (showTrails) {
          for (const f of trailFrames) {
            const playerMap = new Map<string, { x: number; y: number }>()
            if (f && f.players) {
              for (const p of f.players) {
                const pRawX = isFlipped ? -p.x : p.x
                const pRawY = isFlipped ? -p.y : p.y
                const px = (pRawX + 52.5 + PADDING_METERS) * ppm
                const py = (-pRawY + 34 + PADDING_METERS) * ppm
                playerMap.set(`${p.teamId}-${p.playerId}`, { x: px, y: py })
              }
            }
            indexedTrailFrames.push(playerMap)
          }
        }

        const indexedFutureFrame = new Map<string, { x: number; y: number }>()
        if (showTrails && futureFrame && futureFrame.players) {
          for (const p of futureFrame.players) {
            const pRawX = isFlipped ? -p.x : p.x
            const pRawY = isFlipped ? -p.y : p.y
            const px = (pRawX + 52.5 + PADDING_METERS) * ppm
            const py = (-pRawY + 34 + PADDING_METERS) * ppm
            indexedFutureFrame.set(`${p.teamId}-${p.playerId}`, {
              x: px,
              y: py,
            })
          }
        }

        frame.players.forEach(player => {
          const id = `player-${player.teamId}-${player.playerId}`
          processedIds.add(id)

          let node = nodesRef.current.get(id) as Konva.Group | undefined

          // Transform coordinates
          // Data: Center=(0,0), X=[-52.5, 52.5], Y=[-34, 34]
          // Canvas: TopLeft=(0,0)
          const rawX = isFlipped ? -player.x : player.x
          const rawY = isFlipped ? -player.y : player.y
          const x = (rawX + 52.5 + PADDING_METERS) * ppm
          const y = (-rawY + 34 + PADDING_METERS) * ppm // Invert Y + offset
          livePos.set(`${player.teamId}-${player.playerId}`, { x, y })

          // Collect coordinates for the convex hull if it's not a goalkeeper
          const isHome = player.teamId.includes('Home') || player.teamId === '0'
          const isGk = isHome
            ? player.playerId === store.homeGkId
            : player.playerId === store.awayGkId

          if (!isGk) {
            const ptProjected = { x, y }
            const ptRaw = { x: player.x, y: player.y }
            if (isHome) {
              homePoints.push(ptProjected)
              homePointsRaw.push(ptRaw)
            } else {
              awayPoints.push(ptProjected)
              awayPointsRaw.push(ptRaw)
            }
            voronoiPlayers.push({
              playerId: player.playerId,
              teamId: player.teamId,
              isHome,
              x,
              y,
            })
          }

          if (!node) {
            // Create new Group
            node = new Konva.Group({ id })

            const circle = new Konva.Circle({
              radius: playerRadius,
              fill: isHome ? '#EF4444' : '#3B82F6', // Tailwind Red-500 : Blue-500
              stroke: 'white',
              strokeWidth: 2,
            })

            node.add(circle)

            layer.add(node)
            nodesRef.current.set(id, node)
          }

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
                  fill: isHome ? '#EF4444' : '#3B82F6',
                  radius,
                  opacity,
                  listen: false,
                })
                layer.add(trailNode)
                nodesRef.current.set(circleId, trailNode)
                trailNode.moveToBottom() // z-order set once; other overlays re-sink below it
              } else {
                trailNode.radius(radius)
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
            const pFuture = indexedFutureFrame.get(
              `${player.teamId}-${player.playerId}`
            )

            if (p0) {
              let dx = 0
              let dy = 0
              if (pFuture) {
                dx = pFuture.x - p0.x
                dy = pFuture.y - p0.y
              } else if (p1) {
                dx = p0.x - p1.x
                dy = p0.y - p1.y
              }

              const dist = Math.sqrt(dx * dx + dy * dy)
              if (dist > 0.001) {
                const ux = dx / dist
                const uy = dy / dist

                const speed = dist / ppm / dt // m/s
                const arrowLength = Math.min(6.0, speed * 0.4) * ppm

                const startX = p0.x + ux * playerRadius
                const startY = p0.y + uy * playerRadius
                const endX = p0.x + ux * (playerRadius + arrowLength)
                const endY = p0.y + uy * (playerRadius + arrowLength)

                if (!arrowNode) {
                  arrowNode = new Konva.Arrow({
                    id: arrowId,
                    points: [startX, startY, endX, endY],
                    pointerLength: Math.max(5, 0.4 * ppm),
                    pointerWidth: Math.max(4, 0.3 * ppm),
                    fill: isHome ? '#EF4444' : '#3B82F6',
                    stroke: isHome ? '#EF4444' : '#3B82F6',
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
                  arrowNode.fill(isHome ? '#EF4444' : '#3B82F6')
                  arrowNode.stroke(isHome ? '#EF4444' : '#3B82F6')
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

          // Ball coordinates
          const rawBallX = isFlipped ? -frame.ball.x : frame.ball.x
          const rawBallY = isFlipped ? -frame.ball.y : frame.ball.y
          const x = (rawBallX + 52.5 + PADDING_METERS) * ppm
          const y = (-rawBallY + 34 + PADDING_METERS) * ppm

          if (!node) {
            node = new Konva.Group({ id })

            const circle = new Konva.Circle({
              radius: 0.4 * ppm, // Slightly smaller than players (0.6)
              fill: '#FACC15', // Yellow-400
              stroke: 'black',
              strokeWidth: 1,
            })

            node.add(circle)
            layer.add(node)
            nodesRef.current.set(id, node)
          }

          node.visible(true)
          node.position({ x, y })
          node.moveToTop() // Keep ball consistently on top
        }

        // 3. Render Convex Hulls
        const showConvexHull = store.showConvexHull
        const showVoronoi = store.showVoronoi

        // Compute each team's convex hull at most ONCE per frame (only when the
        // overlay is on) and reuse it for both the area label (metres, via the
        // shoelace area) and the rendered hull (pixels). The hull vertex set is
        // invariant under the data→pixel affine transform, so we hull in data
        // space and project the vertices — no second hull computation.
        const projectRaw = (p: { x: number; y: number }) => {
          const rx = isFlipped ? -p.x : p.x
          const ry = isFlipped ? -p.y : p.y
          return {
            x: (rx + 52.5 + PADDING_METERS) * ppm,
            y: (-ry + 34 + PADDING_METERS) * ppm,
          }
        }

        let homeArea = 0
        let awayArea = 0
        let homeHullPixel: { x: number; y: number }[] | null = null
        let awayHullPixel: { x: number; y: number }[] | null = null
        if (showConvexHull) {
          if (homePointsRaw.length >= 3) {
            const hullRaw = computeConvexHull(homePointsRaw)
            homeArea = computePolygonArea(hullRaw)
            homeHullPixel = hullRaw.map(projectRaw)
          }
          if (awayPointsRaw.length >= 3) {
            const hullRaw = computeConvexHull(awayPointsRaw)
            awayArea = computePolygonArea(hullRaw)
            awayHullPixel = hullRaw.map(projectRaw)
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
          const homeAreaStr =
            homePointsRaw.length >= 3 ? `${homeArea.toFixed(1)} m²` : 'N/A'
          const awayAreaStr =
            awayPointsRaw.length >= 3 ? `${awayArea.toFixed(1)} m²` : 'N/A'
          const text = `Home: ${homeAreaStr}   |   Away: ${awayAreaStr}`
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

        // 3b. Render team dimensions (length and width)
        const updateTeamDimensions = (
          teamId: string,
          points: { x: number; y: number }[],
          isLeftToRight: boolean,
          color: string,
          bounds: { minX: number; maxX: number; minY: number; maxY: number }
        ) => {
          const groupId = `${teamId}-dims`
          let group = nodesRef.current.get(groupId) as Konva.Group | undefined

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

            if (!group) {
              group = new Konva.Group({ id: groupId })
              layer.add(group)
              nodesRef.current.set(groupId, group)
            }

            group.destroyChildren()
            group.visible(true)

            const offsetPx = 15
            const tickSize = 4
            const fontSize = Math.max(9, Math.round(0.28 * ppm))

            // Width Indicator (Vertical)
            const xLine = isLeftToRight
              ? bounds.minX - offsetPx
              : bounds.maxX + offsetPx

            group.add(
              new Konva.Line({
                points: [xLine, teamMinY, xLine, teamMaxY],
                stroke: color,
                strokeWidth: 1,
                opacity: 0.8,
              })
            )

            const drawSegment = (
              x1: number,
              y1: number,
              x2: number,
              y2: number
            ) => {
              if (group) {
                group.add(
                  new Konva.Line({
                    points: [x1, y1, x2, y2],
                    stroke: color,
                    strokeWidth: 1,
                    opacity: 0.8,
                  })
                )
              }
            }

            drawSegment(xLine - tickSize, teamMinY, xLine + tickSize, teamMinY)
            drawSegment(xLine - tickSize, teamMaxY, xLine + tickSize, teamMaxY)

            const widthText = new Konva.Text({
              x: isLeftToRight ? xLine - 105 : xLine + 5,
              y: (teamMinY + teamMaxY) / 2 - fontSize / 2,
              width: 100,
              align: isLeftToRight ? 'right' : 'left',
              text: `W: ${W_meters.toFixed(1)}m`,
              fontSize: fontSize,
              fill: color,
              fontStyle: 'bold',
            })
            group.add(widthText)

            // Length Indicator (Horizontal)
            const yLine = isLeftToRight
              ? bounds.maxY + offsetPx
              : bounds.minY - offsetPx

            group.add(
              new Konva.Line({
                points: [teamMinX, yLine, teamMaxX, yLine],
                stroke: color,
                strokeWidth: 1,
                opacity: 0.8,
              })
            )

            drawSegment(teamMinX, yLine - tickSize, teamMinX, yLine + tickSize)
            drawSegment(teamMaxX, yLine - tickSize, teamMaxX, yLine + tickSize)

            const lengthText = new Konva.Text({
              x: (teamMinX + teamMaxX) / 2 - 50,
              y: isLeftToRight ? yLine + 5 : yLine - fontSize - 5,
              width: 100,
              align: 'center',
              text: `L: ${L_meters.toFixed(1)}m`,
              fontSize: fontSize,
              fill: color,
              fontStyle: 'bold',
            })
            group.add(lengthText)

            group.moveToBottom()
            return
          }

          if (group) {
            group.visible(false)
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
          if (id.startsWith('voronoi-cell-') && !processedVoronoiIds.has(id)) {
            node.visible(false)
          }
        })

        // 3e. Formation overlay: lines connect the LIVE players, grouped into the
        // detected formation's lines via per-frame role assignment, so they track
        // and deform with the players in real time. The label stays the formation
        // learned over the analysis window.
        const showFormation = store.showFormation
        const formationResult = store.formationResult
        const formationProcessed = new Set<string>()

        const teamColors: Record<string, string> = {
          home: '#EF4444',
          away: '#3B82F6',
        }

        if (showFormation && formationResult && deadBallOpacity > 0) {
          for (const team of [formationResult.home, formationResult.away]) {
            if (!team) continue
            const color = teamColors[team.teamId] ?? '#22C55E'

            // Live outfield players: data coords drive the assignment, pixel
            // coords (already flipped) drive the drawing. Both arrays are pushed
            // in lockstep in the player loop above, so indices line up.
            const dataPts = team.isHome ? homePointsRaw : awayPointsRaw
            const pixelPts = team.isHome ? homePoints : awayPoints
            if (dataPts.length >= 2) {
              const lineOf = assignPlayersToLines(
                team.anchors,
                dataPts,
                team.isHome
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
                const connId = `formation-${team.teamId}-conn-${lineIdx}`
                formationProcessed.add(connId)
                let conn = nodesRef.current.get(connId) as
                  | Konva.Line
                  | undefined
                if (pts.length < 2) {
                  if (conn) conn.visible(false)
                  continue
                }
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
            const labelText = `${team.label}  (${Math.round(
              team.confidence * 100
            )}%)`
            const fontSize = Math.max(11, Math.round(0.32 * ppm))
            let label = nodesRef.current.get(labelId) as Konva.Text | undefined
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
            const onLeft = team.isHome !== isFlipped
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

              const atkLive = livePos.get(`${a.attackerTeamId}-${a.attackerId}`)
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

        // 4. Hide missing players
        nodesRef.current.forEach((node, id) => {
          if (
            id !== 'home-hull' &&
            id !== 'away-hull' &&
            id !== 'home-dims' &&
            id !== 'away-dims' &&
            id !== 'area-text' &&
            !id.startsWith('voronoi-cell-') &&
            !id.startsWith('formation-') &&
            !id.startsWith('marking-') &&
            !processedIds.has(id)
          ) {
            node.visible(false)
          }
        })

        // Force redraw safely
        // Konva Animation usually handles it, but explicit batchDraw ensures it.
        // layer.batchDraw()
      } catch (err) {
        console.error('PitchCanvas Update Error:', err)
      }
    }

    // Start Loop
    const layer = layerRef.current
    if (layer) {
      const anim = new Konva.Animation(updateFrame, layer)
      anim.start()
      return () => {
        anim.stop()
      }
    }
  }, [width, height])

  return (
    <div
      ref={containerRef}
      className="w-full h-full flex items-center justify-center bg-zinc-950"
    >
      <Stage width={width} height={height}>
        <Layer>
          <PitchGrass width={width} height={height} />
          <PitchMarkings width={width} height={height} />
        </Layer>
        {/* Imperative Layer */}
        <Layer ref={layerRef} />
      </Stage>
    </div>
  )
}

/**
 * Renders plain white background (Schematic style)
 */
function PitchGrass({ width, height }: { width: number; height: number }) {
  return <Rect width={width} height={height} fill="#FFFFFF" />
}

/**
 * Pitch field markings (Detailed)
 */
function PitchMarkings({ width }: { width: number; height: number }) {
  const lineColor = '#9CA3AF' // Gray-400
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
