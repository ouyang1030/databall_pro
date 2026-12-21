import {
  Sankey,
  Tooltip,
  ResponsiveContainer,
  Layer,
  Rectangle,
} from 'recharts'
import { useTranslation } from 'react-i18next'
import type { SankeyData } from '../utils/stats'

interface TransitionSankeyProps {
  onSelect: (index: number) => void
  selected: number | null
  data: SankeyData
  width: number | string
  height: number
  colorMap: Record<string, string>
}

/** Maximum characters shown inline next to a node before truncation */
const MAX_LABEL_CHARS = 18

function truncateLabel(name: string): string {
  return name.length > MAX_LABEL_CHARS
    ? `${name.slice(0, MAX_LABEL_CHARS - 1)}…`
    : name
}

function stripSide(name: string): 'from' | 'to' | null {
  if (name.endsWith(' (From)')) return 'from'
  if (name.endsWith(' (To)')) return 'to'
  return null
}

function cleanNodeName(name: string): string {
  return name.replace(/ \((?:From|To)\)$/, '')
}

// Recharts injects layout-computed numeric props plus the original `payload`
// at render time via React.cloneElement, AFTER the user has constructed the
// JSX with just `<CustomNode colorMap={...} />`. So at the JSX site only
// `colorMap` is present; the layout props are optional from TS's POV.
interface CustomNodeProps {
  colorMap: Record<string, string>
  x?: number
  y?: number
  width?: number
  height?: number
  index?: number
  payload?: { name?: string }
}

const CustomNode = (props: CustomNodeProps) => {
  const {
    x = 0,
    y = 0,
    width = 0,
    height = 0,
    index = 0,
    payload,
    colorMap,
  } = props

  const side = stripSide(payload?.name ?? '')
  const cleanName = cleanNodeName(payload?.name ?? '')
  // Fallback color uses the golden-angle rotation so each node remains
  // visually distinct even when the coding scheme doesn't define one.
  const color = colorMap[cleanName] || `hsl(${(index * 137.5) % 360}, 65%, 55%)`

  // Left column (sources) → label sits to the LEFT of the bar.
  // Right column (targets) → label sits to the RIGHT of the bar.
  // Using the (From)/(To) suffix is reliable because the bipartite layout
  // guarantees `From` nodes are left-side and `To` nodes are right-side,
  // whereas comparing `x` to the container width can't be done here (we
  // don't receive containerWidth from Recharts' node renderer).
  const labelOnLeft = side === 'from'
  const labelX = labelOnLeft ? x - 6 : x + width + 6
  const textAnchor = labelOnLeft ? 'end' : 'start'

  return (
    <Layer key={`CustomNode${index}`}>
      <Rectangle
        x={x}
        y={y}
        width={width}
        height={height}
        fill={color}
        fillOpacity={1}
        radius={2}
      />
      <text
        textAnchor={textAnchor}
        x={labelX}
        y={y + height / 2}
        fontSize="12"
        fill="var(--foreground)"
        dominantBaseline="middle"
        pointerEvents="none"
      >
        <title>{cleanName}</title>
        {truncateLabel(cleanName)}
      </text>
    </Layer>
  )
}

interface CustomLinkProps {
  colorMap: Record<string, string>
  sourceX?: number
  targetX?: number
  sourceY?: number
  targetY?: number
  sourceControlX?: number
  targetControlX?: number
  linkWidth?: number | null
  index?: number
  payload?: { source: { name: string }; target: { name: string } }
  onSelect: (index: number) => void
  selected: number | null
}

const CustomLink = (props: CustomLinkProps) => {
  const {
    sourceX = 0,
    targetX = 0,
    sourceY = 0,
    targetY = 0,
    sourceControlX = 0,
    targetControlX = 0,
    linkWidth,
    index = 0,
    payload,
    onSelect,
    selected,
    colorMap,
  } = props

  // Recharts may invoke the custom link with a missing / zero width while the
  // layout is still settling. Returning null is safe for a functional renderer.
  if (linkWidth == null || linkWidth <= 0) return null
  if (
    !Number.isFinite(sourceX) ||
    !Number.isFinite(targetX) ||
    !Number.isFinite(sourceY) ||
    !Number.isFinite(targetY)
  ) {
    return null
  }

  const cleanName = cleanNodeName(payload?.source.name ?? '')
  const color = colorMap[cleanName] || `hsl(${(index * 137.5) % 360}, 65%, 55%)`

  return (
    <path
      className="cursor-pointer transition-opacity hover:opacity-100"
      onClick={() => onSelect(index)}
      aria-label={cleanName + ' → ' + cleanNodeName(payload?.target.name ?? '')}
      d={`M${sourceX},${sourceY}C${sourceControlX},${sourceY} ${targetControlX},${targetY} ${targetX},${targetY}`}
      stroke={color}
      strokeWidth={linkWidth}
      fill="none"
      strokeOpacity={
        selected === index ? 0.88 : selected === null ? 0.45 : 0.15
      }
    />
  )
}

export function TransitionSankey({
  data,
  onSelect,
  selected,
  width = '100%',
  height = 500,
  colorMap = {},
}: TransitionSankeyProps) {
  const { t } = useTranslation()

  if (!data || data.nodes.length < 2 || data.links.length === 0) {
    return (
      <div
        className="flex items-center justify-center text-foreground-subtle text-sm w-full"
        style={{ height }}
      >
        {t(
          'analysis.descriptiveStats.sankey.insufficientData',
          'Insufficient data for transition analysis'
        )}
      </div>
    )
  }

  return (
    <div style={{ width: width ?? '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <Sankey
          data={data}
          node={<CustomNode colorMap={colorMap} />}
          link={
            <CustomLink
              colorMap={colorMap}
              onSelect={onSelect}
              selected={selected}
            />
          }
          margin={{
            left: 140,
            right: 150,
            top: 20,
            bottom: 20,
          }}
          nodePadding={10}
        >
          <Tooltip
            content={({ payload }) => {
              if (!payload || payload.length === 0) return null
              const item = payload[0]?.payload
              if (!item) return null

              // Link tooltip
              if (item.source && item.target) {
                return (
                  <div className="bg-panel border border-divider-strong text-foreground p-2 shadow-xl rounded-md z-50 text-xs">
                    <div className="font-medium text-foreground">
                      {cleanNodeName(item.source.name)} →{' '}
                      {cleanNodeName(item.target.name)}
                    </div>
                    <div className="mt-1">
                      {t('analysis.sankey.transitions')}
                      {': '}
                      <span className="font-bold">{item.value}</span>
                    </div>
                  </div>
                )
              }
              // Node tooltip
              return (
                <div className="bg-panel border border-divider-strong text-foreground p-2 shadow-xl rounded-md z-50 text-xs">
                  <div className="font-medium">
                    {cleanNodeName(item.name ?? '')}
                  </div>
                  <div className="mt-1 text-muted-foreground">
                    {t('analysis.sankey.value')}
                    {': '}
                    <span className="font-bold text-foreground">
                      {item.value}
                    </span>
                  </div>
                </div>
              )
            }}
          />
        </Sankey>
      </ResponsiveContainer>
    </div>
  )
}
