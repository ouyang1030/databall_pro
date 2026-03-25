import { useRef, useEffect, useState } from 'react'
import { Stage, Layer, Rect, Line, Circle, Arc, Group } from 'react-konva'
import Konva from 'konva'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { getPitchDimensions } from '../utils/coordinates'
import type { InterpolatedPlayer } from '@/features/sync/utils/interpolation'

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
  const nodesRef = useRef<Map<string, Konva.Group>>(new Map())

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
    }

    const updateFrame = () => {
      const video = document.querySelector('video')
      const currentTime = video ? video.currentTime : 0

      const store = useTrackingStore.getState()
      const frame = store.getFrameAtTime(currentTime)

      const layer = layerRef.current
      if (!layer || !frame) {
        return
      }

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
        const ppm = width / 105 // Pixels per meter

        // Scale Radius constant
        const playerRadius = 0.6 * ppm
        // Font size roughly 10px baseline scaled?
        // Keep font size readable, maybe min 10px.

        frame.players.forEach(player => {
          const id = `player-${player.teamId}-${player.playerId}`
          processedIds.add(id)

          let node = nodesRef.current.get(id)

          // Transform coordinates
          // Data: Center=(0,0), X=[-52.5, 52.5], Y=[-34, 34]
          // Canvas: TopLeft=(0,0)
          const x = (player.x + 52.5) * ppm
          const y = (-player.y + 34) * ppm // Invert Y + offset

          if (!node) {
            // Create new Group
            node = new Konva.Group({ id })

            const isHome =
              player.teamId.includes('Home') || player.teamId === '0'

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
        })

        // 2. Render Ball
        if (frame.ball) {
          const id = 'ball'
          processedIds.add(id)

          let node = nodesRef.current.get(id)

          // Ball coordinates
          const x = (frame.ball.x + 52.5) * ppm
          const y = (-frame.ball.y + 34) * ppm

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

        // 2. Hide missing players
        nodesRef.current.forEach((node, id) => {
          if (!processedIds.has(id)) {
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
function PitchMarkings({ width, height }: { width: number; height: number }) {
  const lineColor = '#9CA3AF' // Gray-400
  const lineWidth = Math.max(2, width * 0.005)

  const centerX = width / 2
  const centerY = height / 2
  const ppm = width / 105

  const centerCircleRadius = 9.15 * ppm
  const centerSpotRadius = 0.3 * ppm

  const goalAreaDepth = 5.5 * ppm
  const goalAreaWidth = 18.32 * ppm
  const goalAreaY = (height - goalAreaWidth) / 2

  const penaltyAreaDepth = 16.5 * ppm
  const penaltyAreaWidth = 40.32 * ppm
  const penaltyAreaY = (height - penaltyAreaWidth) / 2

  const penaltySpotDist = 11 * ppm
  const penaltySpotRadius = 0.3 * ppm
  const penaltyArcRadius = 9.15 * ppm

  const arcAngle = ((Math.acos(5.5 / 9.15) * 180) / Math.PI) * 2
  const startAngleOffset = arcAngle / 2

  const cornerRadius = 1 * ppm

  return (
    <Group>
      <Rect
        x={0}
        y={0}
        width={width}
        height={height}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Line
        points={[centerX, 0, centerX, height]}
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

      <Rect
        x={0}
        y={penaltyAreaY}
        width={penaltyAreaDepth}
        height={penaltyAreaWidth}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Rect
        x={0}
        y={goalAreaY}
        width={goalAreaDepth}
        height={goalAreaWidth}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Circle
        x={penaltySpotDist}
        y={centerY}
        radius={penaltySpotRadius}
        fill={lineColor}
      />
      <Arc
        x={penaltySpotDist}
        y={centerY}
        innerRadius={penaltyArcRadius}
        outerRadius={penaltyArcRadius}
        angle={arcAngle}
        rotation={-startAngleOffset}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />

      <Rect
        x={width - penaltyAreaDepth}
        y={penaltyAreaY}
        width={penaltyAreaDepth}
        height={penaltyAreaWidth}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Rect
        x={width - goalAreaDepth}
        y={goalAreaY}
        width={goalAreaDepth}
        height={goalAreaWidth}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Circle
        x={width - penaltySpotDist}
        y={centerY}
        radius={penaltySpotRadius}
        fill={lineColor}
      />
      <Arc
        x={width - penaltySpotDist}
        y={centerY}
        innerRadius={penaltyArcRadius}
        outerRadius={penaltyArcRadius}
        angle={arcAngle}
        rotation={180 - startAngleOffset}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />

      <Arc
        x={0}
        y={0}
        innerRadius={cornerRadius}
        outerRadius={cornerRadius}
        angle={90}
        rotation={0}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Arc
        x={width}
        y={0}
        innerRadius={cornerRadius}
        outerRadius={cornerRadius}
        angle={90}
        rotation={90}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Arc
        x={width}
        y={height}
        innerRadius={cornerRadius}
        outerRadius={cornerRadius}
        angle={90}
        rotation={180}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
      <Arc
        x={0}
        y={height}
        innerRadius={cornerRadius}
        outerRadius={cornerRadius}
        angle={90}
        rotation={270}
        stroke={lineColor}
        strokeWidth={lineWidth}
      />
    </Group>
  )
}
