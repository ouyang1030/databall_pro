import type { Annotation } from '@/lib/bindings'

export interface SunburstNode {
  name: string
  value: number
  children?: SunburstNode[]
}

/**
 * Build hierarchical data for Sunburst Chart
 * Root -> Category -> Subcategory -> Label
 */
export function buildSunburstData(
  annotations: Annotation[],
  metric: 'frequency' | 'duration'
): SunburstNode {
  // Internal builder type: branches always have a children array, so we can
  // push without optional-chaining or `!` assertions throughout the loop.
  type Branch = SunburstNode & { children: SunburstNode[] }

  const root: Branch = { name: 'Total', value: 0, children: [] }
  const catMap = new Map<string, Branch>()
  const subMap = new Map<string, Branch>() // key: cat|sub

  // Compute duration safely, default to 1 frame minimum if no endFrame
  const getValue = (ann: Annotation) => {
    if (metric === 'frequency') return 1
    if (ann.endFrame && ann.endFrame > ann.startFrame) {
      return ann.endFrame - ann.startFrame
    }
    return 1 // Minimal duration
  }

  for (const ann of annotations) {
    const val = getValue(ann)
    root.value += val

    // 1. Category
    let catNode = catMap.get(ann.category)
    if (!catNode) {
      catNode = { name: ann.category, value: 0, children: [] }
      catMap.set(ann.category, catNode)
      root.children.push(catNode)
    }
    catNode.value += val

    // 2. Subcategory (fallback to empty string if missing to maintain 3 levels)
    const subName = ann.subcategory || 'Uncategorized'
    const subKey = JSON.stringify([ann.category, subName])
    let subNode = subMap.get(subKey)
    if (!subNode) {
      subNode = { name: subName, value: 0, children: [] }
      subMap.set(subKey, subNode)
      catNode.children.push(subNode)
    }
    subNode.value += val

    // 3. Label
    let labelNode = subNode.children.find(c => c.name === ann.label)
    if (!labelNode) {
      labelNode = { name: ann.label, value: 0 }
      subNode.children.push(labelNode)
    }
    labelNode.value += val
  }

  return root
}

export interface SankeyData {
  nodes: { name: string }[]
  links: { source: number; target: number; value: number }[]
}

/**
 * Build transition data for Recharts <Sankey>
 */
export function buildSankeyData(
  annotations: Annotation[],
  maxGapSeconds: number,
  fps: number,
  level: 'category' | 'subcategory' | 'label',
  mergeSelfLoops: boolean
): SankeyData {
  const sorted = [...annotations].sort((a, b) => a.startFrame - b.startFrame)

  const linkMap = new Map<string, number>()
  // Guard against zero/negative fps — would otherwise collapse the gap threshold
  // to 0 frames and silently drop every transition.
  const safeFps = fps > 0 ? fps : 25
  const maxGapFrames = Math.max(0, maxGapSeconds * safeFps)

  const getNodeName = (ann: Annotation): string => {
    if (level === 'category') return ann.category
    if (level === 'subcategory')
      return ann.subcategory || `${ann.category} (Misc)`
    return ann.label
  }

  // Generate sequence of items, optionally merging contiguous identical ones
  const flow: { name: string; start: number; end: number }[] = []

  for (const ann of sorted) {
    const name = getNodeName(ann)
    const end = ann.endFrame ?? ann.startFrame

    const prev =
      mergeSelfLoops && flow.length > 0 ? flow[flow.length - 1] : undefined
    if (prev) {
      const gap = ann.startFrame - prev.end
      if (prev.name === name && gap <= maxGapFrames) {
        prev.end = Math.max(prev.end, end)
        continue
      }
    }
    flow.push({ name, start: ann.startFrame, end })
  }

  // Count transitions
  for (let i = 0; i < flow.length - 1; i++) {
    const current = flow[i]
    const next = flow[i + 1]
    if (!current || !next) continue

    const gapFrames = next.start - current.end
    if (gapFrames <= maxGapFrames) {
      const key = JSON.stringify([current.name, next.name])
      linkMap.set(key, (linkMap.get(key) || 0) + 1)
    }
  }

  // Build unique nodes
  const nodeNames = new Set<string>()
  for (const [key] of linkMap.entries()) {
    const [source, target] = JSON.parse(key) as [string, string]
    nodeNames.add(source + ' (From)')
    nodeNames.add(target + ' (To)')
  }

  const nodes = Array.from(nodeNames).map(name => ({ name }))
  const nameToIndex = new Map(nodes.map((n, i) => [n.name, i]))

  const links: { source: number; target: number; value: number }[] = []
  for (const [key, value] of linkMap.entries()) {
    const [sourceName, targetName] = JSON.parse(key) as [string, string]
    const source = nameToIndex.get(sourceName + ' (From)')
    const target = nameToIndex.get(targetName + ' (To)')
    // Both ends were inserted into nameToIndex when we built `nodes` from the
    // same key set, so this guard is purely defensive — never expected to fire.
    if (source === undefined || target === undefined) continue
    links.push({ source, target, value })
  }

  return { nodes, links }
}
