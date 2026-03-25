import { Circle } from 'react-konva'
import type { BallPosition } from '@/lib/bindings'
import { toCanvasCoords } from '../utils/coordinates'

interface BallDotProps {
  ball: BallPosition
  canvasWidth: number
  canvasHeight: number
}

// Ball styling
const BALL_STYLE = {
  fill: '#FFFFFF',
  stroke: '#F97316', // Orange-500
  strokeWidth: 2,
}

export function BallDot({ ball, canvasWidth, canvasHeight }: BallDotProps) {
  const { x, y } = toCanvasCoords(ball.x, ball.y, canvasWidth, canvasHeight)
  const radius = Math.max(5, canvasWidth * 0.01)

  return (
    <>
      {/* Shadow */}
      <Circle x={x + 1} y={y + 1} radius={radius} fill="rgba(0,0,0,0.3)" />
      {/* Ball */}
      <Circle
        x={x}
        y={y}
        radius={radius}
        fill={BALL_STYLE.fill}
        stroke={BALL_STYLE.stroke}
        strokeWidth={BALL_STYLE.strokeWidth}
        shadowColor="black"
        shadowBlur={2}
        shadowOpacity={0.2}
      />
    </>
  )
}
