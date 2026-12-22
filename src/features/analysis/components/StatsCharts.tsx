import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Label } from '@/components/ui/label'
import { Segments } from '@/shared/components/Segments'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { TEAM_COLORS } from '@/features/annotation/utils/annotationTeam'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import {
  buildSunburstData,
  buildSankeyData,
  clockLabel,
  transitions,
  type Flow,
  type SunburstNode,
} from '../utils/stats'
import type { StatsSource, StatRow } from '../utils/statSources'
import { createTagColors } from '../utils/tagColors'
import { Choices } from './Choices'
import { SunburstChart } from './SunburstChart'
import { TransitionSankey } from './TransitionSankey'
import { StatsReview } from './StatsReview'

interface ViewProps {
  active: boolean
  source: StatsSource
  rows: StatRow[]
  filterKey: string
  onJump: () => void
}
type Option = [string, string]
export interface OptionGroup {
  label: string
  options: Option[]
}

export function StatsSelect({
  label,
  isLabelled = false,
  value,
  onChange,
  options = [],
  groups,
}: {
  label: string
  /** The label is written above, where the choices do not say what they are. */
  isLabelled?: boolean
  value: string
  options?: Option[]
  /** Headed groups, listed instead of `options`. */
  groups?: OptionGroup[]
  onChange: (value: string) => void
}) {
  const item = ([id, text]: Option) => (
    <SelectItem key={id} value={id}>
      {text}
    </SelectItem>
  )
  return (
    <div className="min-w-0 space-y-1">
      {isLabelled && (
        <Label className="text-xs text-muted-foreground">{label}</Label>
      )}
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          aria-label={label}
          className="w-full min-w-0 h-8 text-xs"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="max-w-[min(26rem,85vw)]">
          {groups
            ? groups.map(group => (
                <SelectGroup key={group.label}>
                  <SelectLabel>{group.label}</SelectLabel>
                  {group.options.map(item)}
                </SelectGroup>
              ))
            : options.map(item)}
        </SelectContent>
      </Select>
    </div>
  )
}

function useDimensions(source: StatsSource): Option[] {
  const { t } = useTranslation()
  const labels: Record<string, string> = {
    category: t('analysis.filter.category'),
    subcategory: t('analysis.filter.subcategory'),
    label: t('analysis.filter.label'),
    team: t('analysis.eventDistribution.team'),
    player: t('analysis.eventDistribution.player'),
    phase: t('timeline.fifaFilter.phase'),
    eventType: t('analysis.stats.eventType'),
    possession: t('analysis.stats.possession'),
    coder: t('analysis.stats.coder'),
    action: t('analysis.stats.action'),
    receiver: t('analysis.stats.receiver'),
    outcome: t('analysis.stats.outcome'),
    subtype: t('analysis.stats.subtype'),
  }
  return source.dimensions.map(key => [
    key,
    labels[key] ??
      `${t('qualifiers.title')}: ${key.slice(2) || t('qualifiers.ungrouped')}`,
  ])
}

function useStatsColors(source: StatsSource, levels: string[] = []) {
  const teams = useTrackingStore(s => s.providerAnalysis?.teams)
  const buttons = useCodeWindowStore(s =>
    source.kind === 'annotations' ? s.layout?.buttons : undefined
  )
  const tags = createTagColors(buttons ?? [])
  return (path: string[]) => {
    const name = path.at(-1) ?? ''
    if (levels[path.length - 1] === 'team') {
      const team = teams?.find(
        t => t.name?.trim() === name || t.teamId === name
      )
      const side = (team?.side ?? name).toLowerCase()
      if (side === 'home' || side === 'away') return TEAM_COLORS[side]
    }
    return tags.forPath(source.kind === 'annotations' ? path : [name])
  }
}

const split =
  'grid min-w-0 basis-full items-start gap-5 grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]'
const item =
  'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start hover:bg-panel-hover aria-current:bg-primary/15'
const percent = (value: number) => (value * 100).toFixed(1) + '%'

/** A view's own controls, in one line with those both views have. */
const controls = 'ms-auto flex flex-wrap items-center gap-2'

function Share({ count, share }: { count: ReactNode; share: number }) {
  return (
    <>
      <span className="tabular-nums">{count}</span>{' '}
      <span className="w-14 text-end tabular-nums text-muted-foreground">
        {percent(share)}
      </span>
    </>
  )
}

export function DistributionView({
  active,
  source,
  rows,
  filterKey,
  onJump,
}: ViewProps) {
  const { t } = useTranslation()
  const dimensions = useDimensions(source)
  const [levels, setLevels] = useState(source.defaults)
  const [metric, setMetric] = useState<'frequency' | 'duration'>('frequency')
  if (!active) return null
  const hasDuration = source.rows.some(row => row.end > row.start)
  const tree = buildSunburstData(
    rows,
    levels,
    metric,
    t('analysis.stats.missing')
  )
  const change = (i: number, key: string) => {
    const next = levels.slice()
    if (key === 'none') {
      setLevels(next.slice(0, i))
      return
    }
    const other = levels.indexOf(key)
    const previous = levels[i]
    if (other >= 0 && previous) next[other] = previous
    next[i] = key
    setLevels(next)
  }
  const nameOf = (level: string) =>
    dimensions.find(([key]) => key === level)?.[1] ?? level
  return (
    <>
      <div className={controls}>
        <Choices
          label={t('analysis.stats.levels')}
          text={levels.map(nameOf).join(' › ')}
        >
          {Array.from(
            { length: Math.min(3, levels.length + 1, dimensions.length) },
            (_, i) => {
              const options = dimensions.filter(
                ([key]) => i < levels.length || !levels.includes(key)
              )
              if (i > 0) options.unshift(['none', t('analysis.stats.none')])
              return (
                <StatsSelect
                  key={i}
                  isLabelled
                  label={t('analysis.stats.level', { level: i + 1 })}
                  value={levels[i] ?? 'none'}
                  options={options}
                  onChange={v => change(i, v)}
                />
              )
            }
          )}
        </Choices>
        {hasDuration && (
          <Segments
            name="stats-metric"
            label={t('analysis.stats.metric')}
            value={metric}
            onChange={setMetric}
            options={[
              { value: 'frequency', label: t('analysis.stats.count') },
              { value: 'duration', label: t('analysis.stats.duration') },
            ]}
          />
        )}
      </div>
      {tree.value > 0 ? (
        <Distribution
          key={JSON.stringify([filterKey, levels, metric])}
          source={source}
          levels={levels}
          tree={tree}
          metric={metric}
          onJump={onJump}
        />
      ) : (
        <p className="basis-full py-12 text-center text-sm text-muted-foreground">
          {t('analysis.scope.empty')}
        </p>
      )}
    </>
  )
}

function Distribution({
  source,
  tree,
  levels,
  metric,
  onJump,
}: {
  source: StatsSource
  levels: string[]
  tree: SunburstNode
  metric: 'frequency' | 'duration'
  onJump: () => void
}) {
  const { t } = useTranslation()
  const color = useStatsColors(source, levels)
  const [path, setPath] = useState<string[]>([])
  // The levels gone into; a leaf is chosen among its siblings.
  const nodes = [tree]
  let selected: SunburstNode | undefined
  for (const name of path) {
    selected = nodes.at(-1)?.children?.find(child => child.name === name)
    if (!selected?.children?.length) break
    nodes.push(selected)
  }
  const focus = nodes.at(-1) ?? tree
  const prefix = path.slice(0, nodes.length - 1)
  const amount = ({ value }: SunburstNode) =>
    metric === 'duration' ? clockLabel(value) : String(value)
  const ranked = [...(focus.children ?? [])].sort((a, b) => b.value - a.value)
  return (
    <div className={split}>
      <div className="w-full max-w-lg min-w-0 justify-self-center">
        <SunburstChart
          data={focus}
          path={prefix}
          onSelect={setPath}
          colorForPath={color}
          width={430}
          height={430}
          label={amount}
        />
      </div>
      <div className="min-w-0 space-y-2 text-xs">
        <nav className="flex flex-wrap items-baseline gap-1.5 px-2">
          {nodes.map((node, i) => (
            <span key={i} className="contents">
              {i > 0 && (
                <span aria-hidden="true" className="text-muted-foreground">
                  ›
                </span>
              )}
              <button
                type="button"
                disabled={i === path.length}
                className="font-medium enabled:hover:underline"
                onClick={() => setPath(path.slice(0, i))}
              >
                {i === 0 ? t('analysis.filter.all') : node.name}{' '}
                <span className="tabular-nums">{amount(node)}</span>
              </button>
            </span>
          ))}
        </nav>
        <div className="max-h-72 overflow-y-auto">
          {ranked.map(child => (
            <button
              type="button"
              className={item}
              aria-current={child === selected}
              key={child.name}
              onClick={() => setPath([...prefix, child.name])}
            >
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ background: color([...prefix, child.name]) }}
              />
              <span className="min-w-0 flex-1">{child.name}</span>{' '}
              <Share count={amount(child)} share={child.value / focus.value} />
            </button>
          ))}
        </div>
        {selected?.moments && (
          <StatsReview
            key={JSON.stringify(path)}
            moments={selected.moments}
            onJump={onJump}
          />
        )}
      </div>
    </div>
  )
}

export function FlowView({
  active,
  source,
  rows,
  filterKey,
  onJump,
}: ViewProps) {
  const { t } = useTranslation()
  const dimensions = useDimensions(source).filter(
    ([id]) => id !== 'team' && id !== 'coder'
  )
  const [level, setLevel] = useState(source.transition)
  const [gap, setGap] = useState(60)
  const [merge, setMerge] = useState(true)
  const [limit, setLimit] = useState(12)
  if (!active) return null
  const flows = transitions(rows, level, gap, merge)
  return (
    <>
      <div className={controls}>
        <StatsSelect
          label={t('analysis.descriptiveStats.sankey.granularity')}
          value={level}
          onChange={setLevel}
          options={dimensions}
        />
        <Choices
          label={t('analysis.stats.rules')}
          text={t(merge ? 'analysis.stats.gap' : 'analysis.stats.gapUnmerged', {
            value: gap,
          })}
        >
          <label className="flex flex-col gap-1">
            {t('analysis.stats.gap', { value: gap })}
            <input
              type="range"
              min={5}
              max={120}
              step={5}
              value={gap}
              onChange={e => setGap(e.target.valueAsNumber)}
            />
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={merge}
              onChange={e => setMerge(e.target.checked)}
            />
            {t('analysis.descriptiveStats.sankey.mergeLoops')}
          </label>
          <StatsSelect
            isLabelled
            label={t('analysis.stats.flows')}
            value={String(limit)}
            onChange={v => setLimit(Number(v))}
            options={[
              ['12', '12'],
              ['25', '25'],
              ['0', t('analysis.filter.all')],
            ]}
          />
        </Choices>
      </div>
      {flows.length ? (
        <FlowChart
          key={JSON.stringify([filterKey, level, gap, merge])}
          source={source}
          flows={flows}
          limit={limit || flows.length}
          onJump={onJump}
        />
      ) : (
        <p className="basis-full py-12 text-center text-sm text-muted-foreground">
          {t('analysis.descriptiveStats.sankey.insufficientData')}
        </p>
      )}
    </>
  )
}

function FlowChart({
  source,
  flows,
  limit,
  onJump,
}: {
  source: StatsSource
  flows: Flow[]
  /** How many the chart draws; the list has them all. */
  limit: number
  onJump: () => void
}) {
  const [selected, setSelected] = useState<number | null>(null)
  const current = selected === null ? undefined : flows[selected]
  const color = useStatsColors(source)
  const map = Object.fromEntries(
    flows.flatMap(flow =>
      [flow.from, flow.to].map(name => [name, color([name])])
    )
  )
  const drawn = flows.slice(0, limit)
  const height = Math.max(
    360,
    Math.max(
      new Set(drawn.map(f => f.from)).size,
      new Set(drawn.map(f => f.to)).size
    ) * 32
  )
  // Under their origin, whose total is what the shares are of.
  const origins = new Map<string, (Flow & { index: number })[]>()
  for (const [index, flow] of flows.entries()) {
    const group = origins.get(flow.from) ?? []
    group.push({ ...flow, index })
    origins.set(flow.from, group)
  }
  const total = (of: Flow[]) => of.reduce((n, f) => n + f.moments.length, 0)
  return (
    <div className={split}>
      <div className="max-h-[480px] min-w-0 overflow-auto">
        <div className="min-w-[540px]">
          <TransitionSankey
            data={buildSankeyData(drawn)}
            height={height}
            width="100%"
            colorMap={map}
            selected={selected !== null && selected < limit ? selected : null}
            onSelect={setSelected}
          />
        </div>
      </div>
      <div className="min-w-0 space-y-2 text-xs">
        <div className="max-h-72 space-y-2 overflow-y-auto">
          {[...origins]
            .sort(([, a], [, b]) => total(b) - total(a))
            .map(([from, targets]) => (
              <div key={from} role="group" aria-label={from}>
                <p className="flex items-center gap-2 px-2 font-medium">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{ background: map[from] }}
                  />
                  {from} <span className="tabular-nums">{total(targets)}</span>
                </p>
                {targets.map(({ to, index, moments, share }) => (
                  <button
                    type="button"
                    className={item + ' ps-6'}
                    key={index}
                    aria-current={index === selected}
                    onClick={() => setSelected(index)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="inline-block rtl:-scale-x-100">→</span>{' '}
                      {to}
                    </span>{' '}
                    <Share count={moments.length} share={share} />
                  </button>
                ))}
              </div>
            ))}
        </div>
        {current && (
          <StatsReview
            key={selected}
            moments={current.moments}
            onJump={onJump}
          />
        )}
      </div>
    </div>
  )
}
