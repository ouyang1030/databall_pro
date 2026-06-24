import { useMemo } from 'react'
import { Stage, Layer, Circle, Line, Rect, Group } from 'react-konva'

import {
  FIELD_LENGTH_M,
  FIELD_WIDTH_M,
  FIELD_REFERENCES,
} from '../utils/fieldReferences'

/**
 * Shared 2D pitch point-picker schematic. Paints the FIFA-standard pitch
 * outline + reference-point dots; clicking a dot fires `onPick(refId)`.
 *
 * Extracted from `NPointCalibrationDialog` so the dialog (large) and the
 * RightPanel inline picker (compact, resizable) render the exact same pitch
 * geometry — one source of truth for `fieldToSchematic` + the box/circle
 * outlines instead of two copies that drift apart.
 *
 * `placedIds` drives the green "placed" styling; `armedRefId` the yellow
 * "armed" ring. Both panels keep their correspondence data in their own shape
 * (Map / Record) and pass a plain `Set` of placed ids here.
 */

const SCHEMATIC_MARGIN = 14 // padding around the pitch inside the frame
const ASPECT = FIELD_WIDTH_M / FIELD_LENGTH_M

interface PitchSchematicProps {
  /** Stage width in px; height + margins derive from the FIFA aspect ratio. */
  width: number
  /** Reference-point ids that already have a pixel correspondence placed. */
  placedIds: ReadonlySet<string>
  /** The currently-armed reference, or null. */
  armedRefId: string | null
  onPick: (refId: string) => void
}

export function PitchSchematic({
  width,
  placedIds,
  armedRefId,
  onPick,
}: PitchSchematicProps) {
  const height = Math.round(width * ASPECT + SCHEMATIC_MARGIN * 2 * ASPECT)
  const innerW = width - SCHEMATIC_MARGIN * 2
  const innerH = height - SCHEMATIC_MARGIN * 2

  /** Convert field meters → schematic pixel coordinates. */
  const fieldToSchematic = useMemo(() => {
    return (field: [number, number]): [number, number] => [
      SCHEMATIC_MARGIN + (field[0] / FIELD_LENGTH_M) * innerW,
      SCHEMATIC_MARGIN + (field[1] / FIELD_WIDTH_M) * innerH,
    ]
  }, [innerW, innerH])

  const pitchOutline = useMemo(() => {
    const tl = fieldToSchematic([0, 0])
    const tr = fieldToSchematic([FIELD_LENGTH_M, 0])
    const br = fieldToSchematic([FIELD_LENGTH_M, FIELD_WIDTH_M])
    const bl = fieldToSchematic([0, FIELD_WIDTH_M])
    return [...tl, ...tr, ...br, ...bl]
  }, [fieldToSchematic])

  const halfwayLine = useMemo(() => {
    const top = fieldToSchematic([FIELD_LENGTH_M / 2, 0])
    const bot = fieldToSchematic([FIELD_LENGTH_M / 2, FIELD_WIDTH_M])
    return [...top, ...bot]
  }, [fieldToSchematic])

  const boxOutline = (field: [number, number, number, number]) => {
    const [tl, tr, br, bl] = [
      fieldToSchematic([field[0], field[1]]),
      fieldToSchematic([field[2], field[1]]),
      fieldToSchematic([field[2], field[3]]),
      fieldToSchematic([field[0], field[3]]),
    ]
    return [...tl, ...tr, ...br, ...bl]
  }

  const center = fieldToSchematic([FIELD_LENGTH_M / 2, FIELD_WIDTH_M / 2])
  const centerRadiusPx = (9.15 / FIELD_LENGTH_M) * innerW

  // Penalty arcs (the "D") — only the segment bulging past the 16.5 m box edge.
  const penaltyArc = (cxM: number, theta0: number, theta1: number) => {
    const R = 9.15
    const cyM = FIELD_WIDTH_M / 2
    const segs = 16
    const pts: number[] = []
    for (let i = 0; i <= segs; i++) {
      const th = theta0 + ((theta1 - theta0) * i) / segs
      const [px, py] = fieldToSchematic([
        cxM + R * Math.cos(th),
        cyM + R * Math.sin(th),
      ])
      pts.push(px, py)
    }
    return pts
  }
  const arcHalf = Math.acos((16.5 - 11) / 9.15)
  const leftArc = penaltyArc(11, -arcHalf, arcHalf)
  const rightArc = penaltyArc(
    FIELD_LENGTH_M - 11,
    Math.PI - arcHalf,
    Math.PI + arcHalf
  )

  // Corner arcs (1 m quarter circles), quarter facing into the pitch.
  const cornerArc = (cxM: number, cyM: number, a0: number) => {
    const R = 1
    const segs = 6
    const pts: number[] = []
    for (let i = 0; i <= segs; i++) {
      const th = a0 + ((Math.PI / 2) * i) / segs
      const [px, py] = fieldToSchematic([
        cxM + R * Math.cos(th),
        cyM + R * Math.sin(th),
      ])
      pts.push(px, py)
    }
    return pts
  }
  const cornerArcs = [
    cornerArc(0, 0, 0),
    cornerArc(FIELD_LENGTH_M, 0, Math.PI / 2),
    cornerArc(FIELD_LENGTH_M, FIELD_WIDTH_M, Math.PI),
    cornerArc(0, FIELD_WIDTH_M, (3 * Math.PI) / 2),
  ]
  // Reference dot radius scales mildly with size so a small panel stays legible.
  const dotRadius = Math.max(3.5, Math.min(6, width / 55))

  return (
    <Stage width={width} height={height}>
      <Layer listening={false}>
        <Rect x={0} y={0} width={width} height={height} fill="#0a4b2f" />
        <Line points={pitchOutline} closed stroke="#ffffff" strokeWidth={1} />
        <Line points={halfwayLine} stroke="#ffffff" strokeWidth={1} />
        <Line
          points={boxOutline([0, 13.84, 16.5, 54.16])}
          closed
          stroke="#ffffff"
          strokeWidth={1}
        />
        <Line
          points={boxOutline([88.5, 13.84, 105, 54.16])}
          closed
          stroke="#ffffff"
          strokeWidth={1}
        />
        <Line
          points={boxOutline([0, 24.84, 5.5, 43.16])}
          closed
          stroke="#ffffff"
          strokeWidth={1}
        />
        <Line
          points={boxOutline([99.5, 24.84, 105, 43.16])}
          closed
          stroke="#ffffff"
          strokeWidth={1}
        />
        <Circle
          x={center[0]}
          y={center[1]}
          radius={centerRadiusPx}
          stroke="#ffffff"
          strokeWidth={1}
        />
        <Line points={leftArc} stroke="#ffffff" strokeWidth={1} />
        <Line points={rightArc} stroke="#ffffff" strokeWidth={1} />
        {cornerArcs.map((pts, i) => (
          <Line key={i} points={pts} stroke="#ffffff" strokeWidth={1} />
        ))}
      </Layer>
      <Layer>
        {FIELD_REFERENCES.map(ref => {
          const [x, y] = fieldToSchematic(ref.field)
          const isPlaced = placedIds.has(ref.id)
          const isArmed = armedRefId === ref.id
          const color = isPlaced ? '#22c55e' : isArmed ? '#facc15' : '#cbd5e1'
          return (
            <Group
              key={ref.id}
              x={x}
              y={y}
              onClick={() => onPick(ref.id)}
              onTap={() => onPick(ref.id)}
            >
              <Circle
                radius={dotRadius}
                fill={isPlaced ? color : '#0a4b2f'}
                stroke={color}
                strokeWidth={isArmed ? 2.5 : 1.5}
              />
            </Group>
          )
        })}
      </Layer>
    </Stage>
  )
}
