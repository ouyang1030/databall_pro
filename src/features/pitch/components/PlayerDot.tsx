import { Circle, Text, Group } from 'react-konva'
import type { PlayerPosition } from '@/lib/bindings'
import { toCanvasCoords } from '../utils/coordinates'

interface PlayerDotProps {
  player: PlayerPosition
  canvasWidth: number
  canvasHeight: number
  showLabel?: boolean
}

// Team colors
// Team colors - verified palette
const TEAM_COLORS: Record<
  string,
  { fill: string; stroke: string; text: string }
> = {
  Home: { fill: '#EF4444', stroke: '#991B1B', text: '#FFFFFF' }, // Red
  Away: { fill: '#3B82F6', stroke: '#1E40AF', text: '#FFFFFF' }, // Blue
  // Fallbacks
  home: { fill: '#EF4444', stroke: '#991B1B', text: '#FFFFFF' },
  away: { fill: '#3B82F6', stroke: '#1E40AF', text: '#FFFFFF' },
  default: { fill: '#9CA3AF', stroke: '#4B5563', text: '#000000' },
}

const DEFAULT_STYLE = { fill: '#9CA3AF', stroke: '#4B5563', text: '#000000' }

export function PlayerDot({
  player,
  canvasWidth,
  canvasHeight,
  showLabel = true,
}: PlayerDotProps) {
  const { x, y } = toCanvasCoords(player.x, player.y, canvasWidth, canvasHeight)
  const style = TEAM_COLORS[player.teamId] ?? DEFAULT_STYLE

  // Responsive sizing
  const radius = Math.max(7, canvasWidth * 0.016) // Slightly larger
  const strokeWidth = Math.max(1, radius * 0.15)

  // Extract jersey number from playerId (e.g. "Home_11" -> "11")
  // Or just use the string if short
  const label = player.playerId.split('_').pop() || player.playerId

  return (
    <Group>
      {/* Shadow for depth */}
      <Circle x={x + 1} y={y + 1} radius={radius} fill="rgba(0,0,0,0.3)" />

      {/* Player marker */}
      <Circle
        x={x}
        y={y}
        radius={radius}
        fill={style.fill}
        stroke={style.stroke}
        strokeWidth={strokeWidth}
        shadowColor="black"
        shadowBlur={2}
        shadowOpacity={0.2}
        shadowOffset={{ x: 1, y: 1 }}
      />

      {/* Jersey Number */}
      {showLabel && (
        <Text
          x={x - radius}
          y={y - radius * 0.5} // Centered vertically in circle
          text={label}
          fontSize={radius * 1.1}
          fontStyle="bold"
          fontFamily="Arial, sans-serif"
          fill={style.text}
          width={radius * 2}
          align="center"
          verticalAlign="middle"
          listening={false} // Click through to dot
        />
      )}
    </Group>
  )
}
