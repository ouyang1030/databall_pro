import { useState } from 'react'
import type { SunburstNode } from '../utils/stats'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { useTranslation } from 'react-i18next'

interface SunburstChartProps {
  data: SunburstNode
  width: number
  height: number
  metric: 'frequency' | 'duration'
  fps: number
}

/** Empty inner circle radius as a fraction of `baseRadius` (= min(width,height)/2).
 *  Used both by the slice layout (where rings start) and by the "Back" hotspot
 *  drawn at the center — they must agree, or the hotspot misaligns with rings. */
const INNER_RADIUS_RATIO = 0.2

interface Slice {
  id: string
  name: string
  value: number
  startAngle: number
  endAngle: number
  innerRadius: number
  outerRadius: number
  color: string
  level: number
  node: SunburstNode
}

// Generate pleasing HSL palettes
function getColor(
  index: number,
  level: number,
  parentHue = 0
): { color: string; hue: number } {
  if (level === 0) return { color: '#ffffff', hue: 0 } // Center is typically white/transparent
  if (level === 1) {
    const hue = (index * 137.5) % 360 // Use golden angle for visually distinct hues
    return { color: `hsl(${hue}, 70%, 50%)`, hue }
  }
  if (level === 2) {
    return {
      color: `hsl(${parentHue}, 60%, ${40 + (index % 3) * 10}%)`,
      hue: parentHue,
    }
  }
  return {
    color: `hsl(${parentHue}, 50%, ${30 + (index % 4) * 10}%)`,
    hue: parentHue,
  }
}

function polarToCartesian(
  centerX: number,
  centerY: number,
  radius: number,
  angleInRadians: number
) {
  return {
    x: centerX + radius * Math.cos(angleInRadians - Math.PI / 2),
    y: centerY + radius * Math.sin(angleInRadians - Math.PI / 2),
  }
}

function describeArc(
  x: number,
  y: number,
  innerRadius: number,
  outerRadius: number,
  startAngle: number,
  endAngle: number
) {
  // If full circle
  if (endAngle - startAngle >= Math.PI * 2 - 0.0001) {
    return `
      M ${x} ${y - outerRadius}
      A ${outerRadius} ${outerRadius} 0 1 1 ${x} ${y + outerRadius}
      A ${outerRadius} ${outerRadius} 0 1 1 ${x} ${y - outerRadius}
      M ${x} ${y - innerRadius}
      A ${innerRadius} ${innerRadius} 0 1 0 ${x} ${y + innerRadius}
      A ${innerRadius} ${innerRadius} 0 1 0 ${x} ${y - innerRadius}
      Z
    `
  }

  const start = polarToCartesian(x, y, outerRadius, endAngle)
  const end = polarToCartesian(x, y, outerRadius, startAngle)
  const startInner = polarToCartesian(x, y, innerRadius, endAngle)
  const endInner = polarToCartesian(x, y, innerRadius, startAngle)

  const largeArcFlag = endAngle - startAngle <= Math.PI ? '0' : '1'

  return [
    'M',
    start.x,
    start.y,
    'A',
    outerRadius,
    outerRadius,
    0,
    largeArcFlag,
    0,
    end.x,
    end.y,
    'L',
    endInner.x,
    endInner.y,
    'A',
    innerRadius,
    innerRadius,
    0,
    largeArcFlag,
    1,
    startInner.x,
    startInner.y,
    'Z',
  ].join(' ')
}

export function SunburstChart({
  data,
  width,
  height,
  metric,
  fps,
}: SunburstChartProps) {
  const { t } = useTranslation()
  // Center Zoom: maintain a history of nodes we drilled into
  const [zoomPath, setZoomPath] = useState<SunburstNode[]>([data])
  // Track the upstream dataset identity so we can reset the drill-down stack
  // when it changes (metric / time-scope switch). Done as render-phase setState
  // — React aborts the in-flight render and re-runs with fresh state, no effect
  // round-trip required.
  const [prevData, setPrevData] = useState(data)
  if (prevData !== data) {
    setPrevData(data)
    setZoomPath([data])
  }

  const activeNode = zoomPath[zoomPath.length - 1] ?? data

  const slices = (() => {
    const list: Slice[] = []
    const baseRadius = Math.min(width, height) / 2
    const centerRadius = baseRadius * INNER_RADIUS_RATIO

    // We visually adjust layer thickness so everything fits nicely.
    // If zoom level is deep, we might only have 1 or 2 levels below it
    const maxDepth = 3 // (Cat -> Sub -> Label)
    const layerThickness = (baseRadius - centerRadius) / maxDepth

    // Recursive fn to flatmap tree
    function traverse(
      node: SunburstNode,
      startAngle: number,
      endAngle: number,
      level: number,
      parentHue: number
    ) {
      // Don't render deeper than what fits, or if angle is invisibly small
      if (level > maxDepth || endAngle - startAngle < 0.01) return

      let currentAngle = startAngle
      const totalValue = node.value

      const children = node.children || []

      children.forEach((child, i) => {
        const sliceAngle =
          totalValue === 0
            ? 0
            : (child.value / totalValue) * (endAngle - startAngle)
        const sliceEndAngle = currentAngle + sliceAngle

        const { color, hue } = getColor(i, level + 1, parentHue)

        const innerR = centerRadius + level * layerThickness
        const outerR = innerR + layerThickness

        list.push({
          id: `${level}-${i}-${child.name}`,
          name: child.name,
          value: child.value,
          startAngle: currentAngle,
          endAngle: sliceEndAngle,
          innerRadius: innerR,
          outerRadius: outerR,
          color,
          level: level + 1,
          node: child,
        })

        if (child.children && child.children.length > 0) {
          traverse(child, currentAngle, sliceEndAngle, level + 1, hue)
        }

        currentAngle = sliceEndAngle
      })
    }

    traverse(activeNode, 0, Math.PI * 2, 0, 0)
    return list
  })()

  const handleSliceClick = (slice: Slice) => {
    // Only drill down if it has children
    if (slice.node.children && slice.node.children.length > 0) {
      setZoomPath([...zoomPath, slice.node])
    }
  }

  const handleCenterClick = () => {
    if (zoomPath.length > 1) {
      setZoomPath(zoomPath.slice(0, -1)) // go up
    }
  }

  // Draw SVG
  const cx = width / 2
  const cy = height / 2
  const innerCircleRadius = (Math.min(width, height) / 2) * INNER_RADIUS_RATIO

  const isZoomed = zoomPath.length > 1

  return (
    <div
      className="relative max-w-full"
      style={{ width, aspectRatio: `${width}/${height}` }}
    >
      <TooltipProvider delayDuration={150}>
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={t('analysis.descriptiveStats.sunburst', 'Sunburst Chart')}
          className="h-auto w-full select-none outline-none"
        >
          {/* Inner circle (Click to go up) */}
          <circle
            cx={cx}
            cy={cy}
            r={innerCircleRadius}
            className={
              isZoomed
                ? 'fill-panel cursor-pointer transition-colors hover:fill-panel-hover'
                : 'fill-panel'
            }
            onClick={handleCenterClick}
          />
          {isZoomed ? (
            <text
              x={cx}
              y={cy}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize="12"
              className="pointer-events-none fill-muted-foreground"
            >
              {t('analysis.descriptiveStats.sunburst.back', '← Back')}
            </text>
          ) : (
            <text
              x={cx}
              y={cy}
              textAnchor="middle"
              dominantBaseline="middle"
              fontSize="14"
              fontWeight="bold"
              className="pointer-events-none fill-foreground"
            >
              {t('analysis.descriptiveStats.sunburst.all', 'All')}
            </text>
          )}

          {slices.map(slice => {
            const d = describeArc(
              cx,
              cy,
              slice.innerRadius + 1, // +1 for tiny gap padding between rings
              slice.outerRadius - 1, // -1 padding
              slice.startAngle,
              slice.endAngle
            )

            return (
              <Tooltip key={slice.id}>
                <TooltipTrigger asChild>
                  <path
                    d={d}
                    fill={slice.color}
                    stroke="var(--panel)"
                    strokeWidth={1.5}
                    className="hover:opacity-80 transition-opacity cursor-pointer duration-200"
                    onClick={() => handleSliceClick(slice)}
                  />
                </TooltipTrigger>
                <TooltipContent className="bg-panel border-divider-strong text-foreground p-2 shadow-xl z-50">
                  <div className="text-sm font-medium">{slice.name}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    {metric === 'duration'
                      ? t('analysis.descriptiveStats.sunburst.duration', {
                          sec: (slice.value / fps).toFixed(2),
                          frames: slice.value,
                          defaultValue: `Duration: ${(slice.value / fps).toFixed(2)}s (${slice.value} frames)`,
                        })
                      : t('analysis.descriptiveStats.sunburst.count', {
                          value: slice.value,
                          defaultValue: `Count: ${slice.value}`,
                        })}
                    {slice.node.children
                      ? ` • ${t('analysis.descriptiveStats.sunburst.subItems', { count: slice.node.children.length, defaultValue: `${slice.node.children.length} sub-items` })}`
                      : ''}
                  </div>
                  {slice.node.children && slice.node.children.length > 0 && (
                    <div className="text-[10px] text-foreground-subtle mt-1">
                      {t(
                        'analysis.descriptiveStats.sunburst.clickToZoom',
                        'Click to Zoom'
                      )}
                    </div>
                  )}
                </TooltipContent>
              </Tooltip>
            )
          })}
        </svg>
      </TooltipProvider>
    </div>
  )
}
