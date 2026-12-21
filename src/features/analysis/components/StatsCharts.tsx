import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { FIFA_TEAM_COLORS } from '@/features/annotation/utils/fifaRows'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import {
  buildSunburstData,
  buildSankeyData,
  transitions,
  type Flow,
  type SunburstNode,
} from '../utils/stats'
import type { StatsSource, StatRow } from '../utils/statSources'
import { createTagColors } from '../utils/tagColors'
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
  value,
  onChange,
  options = [],
  groups,
}: {
  label: string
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
      <Label className="text-xs text-muted-foreground">{label}</Label>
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
      t('qualifiers.title') +
        ' · ' +
        (key.slice(2) || t('qualifiers.ungrouped')),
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
      if (side === 'home' || side === 'away') return FIFA_TEAM_COLORS[side]
    }
    return tags.forPath(source.kind === 'annotations' ? path : [name])
  }
}

const controls =
  'grid grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))] gap-3 mb-4'
const split =
  'grid grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))] gap-5 items-start'
const item =
  'flex w-full items-center gap-2 rounded-md p-2 text-start hover:bg-panel-hover text-xs'
const percent = (value: number) => (value * 100).toFixed(1) + '%'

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
  return (
    <>
      <div className={controls}>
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
                label={t('analysis.stats.level', { level: i + 1 })}
                value={levels[i] ?? 'none'}
                options={options}
                onChange={v => change(i, v)}
              />
            )
          }
        )}
        {hasDuration && (
          <StatsSelect
            label={t('analysis.stats.metric')}
            value={metric}
            onChange={v =>
              setMetric(v === 'duration' ? 'duration' : 'frequency')
            }
            options={[
              ['frequency', t('analysis.descriptiveStats.metrics.frequency')],
              ['duration', t('analysis.descriptiveStats.metrics.duration')],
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
        <p className="py-12 text-center text-sm text-muted-foreground">
          {t('analysis.descriptiveStats.noData')}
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
  let focus = tree
  const prefix: string[] = []
  let selected: SunburstNode | undefined
  for (const name of path) {
    selected = focus.children?.find(child => child.name === name)
    if (!selected?.children?.length) break
    focus = selected
    prefix.push(name)
  }
  return (
    <div className={split}>
      <div className="min-w-0 w-full max-w-lg justify-self-center flex flex-col items-center gap-3">
        <SunburstChart
          data={focus}
          path={prefix}
          onSelect={setPath}
          colorForPath={color}
          width={430}
          height={430}
          metric={metric}
        />
        <div className="w-full max-h-48 overflow-y-auto">
          {focus.children?.map(child => (
            <button
              type="button"
              className={item + ' aria-current:bg-panel-raised'}
              aria-current={child === selected}
              key={child.name}
              onClick={() => setPath([...prefix, child.name])}
            >
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ background: color([...prefix, child.name]) }}
              />
              <span className="flex-1">{child.name}</span>
              <span className="tabular-nums">
                {metric === 'duration'
                  ? t('analysis.descriptiveStats.seconds', {
                      value: child.value.toFixed(1),
                    })
                  : child.value}
              </span>
              <span className="w-14 text-end tabular-nums text-muted-foreground">
                {percent(child.value / focus.value)}
              </span>
            </button>
          ))}
        </div>
      </div>
      {path.length > 0 && (
        <div className="min-w-0 space-y-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setPath(path.slice(0, -1))}
          >
            {t('analysis.descriptiveStats.sunburst.back')}
          </Button>
          {selected?.moments && (
            <StatsReview
              key={JSON.stringify(path)}
              moments={selected.moments}
              title={path.join(' / ')}
              onJump={onJump}
            />
          )}
        </div>
      )}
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
        <StatsSelect
          label={t('analysis.stats.flows')}
          value={String(limit)}
          onChange={v => setLimit(Number(v))}
          options={[
            ['12', '12'],
            ['25', '25'],
            ['0', t('analysis.filter.all')],
          ]}
        />
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          {t('analysis.descriptiveStats.sankey.threshold')} ·{' '}
          {t('analysis.descriptiveStats.seconds', { value: gap })}
          <input
            type="range"
            min={5}
            max={120}
            step={5}
            value={gap}
            className="h-8"
            onChange={e => setGap(e.target.valueAsNumber)}
          />
        </label>
        <label className="flex gap-2 items-center text-xs">
          <input
            type="checkbox"
            checked={merge}
            onChange={e => setMerge(e.target.checked)}
          />
          {t('analysis.descriptiveStats.sankey.mergeLoops')}
        </label>
      </div>
      {flows.length ? (
        <FlowChart
          key={JSON.stringify([filterKey, level, gap, merge, limit])}
          source={source}
          flows={limit ? flows.slice(0, limit) : flows}
          onJump={onJump}
        />
      ) : (
        <p className="py-12 text-center text-sm text-muted-foreground">
          {t('analysis.descriptiveStats.sankey.insufficientData')}
        </p>
      )}
    </>
  )
}

function FlowChart({
  source,
  flows,
  onJump,
}: {
  source: StatsSource
  flows: Flow[]
  onJump: () => void
}) {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<number | null>(null)
  const current = selected === null ? undefined : flows[selected]
  const color = useStatsColors(source)
  const map = Object.fromEntries(
    flows.flatMap(flow =>
      [flow.from, flow.to].map(name => [name, color([name])])
    )
  )
  const graph = buildSankeyData(flows)
  const height = Math.max(
    360,
    Math.max(
      new Set(flows.map(f => f.from)).size,
      new Set(flows.map(f => f.to)).size
    ) * 32
  )
  return (
    <div className="flex flex-wrap gap-4 items-start">
      <div className="min-w-0 flex-[2_1_35rem] max-h-[480px] overflow-auto">
        <div className="min-w-[540px]">
          <TransitionSankey
            data={graph}
            height={height}
            width="100%"
            colorMap={map}
            selected={selected}
            onSelect={setSelected}
          />
        </div>
      </div>
      <div className="min-w-0 flex-[1_1_17rem] space-y-2">
        {current ? (
          <>
            <Button size="sm" variant="ghost" onClick={() => setSelected(null)}>
              {t('analysis.descriptiveStats.sunburst.back')}
            </Button>
            <StatsReview
              key={selected}
              moments={current.moments}
              title={
                current.from +
                ' → ' +
                current.to +
                ' · ' +
                percent(current.share)
              }
              onJump={onJump}
            />
          </>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {t('analysis.stats.share')}
            </p>
            <div className="max-h-[420px] overflow-y-auto">
              {flows.map((flow, i) => (
                <button
                  type="button"
                  className={item}
                  key={i}
                  onClick={() => setSelected(i)}
                >
                  <span
                    className="size-2 rounded-full shrink-0"
                    style={{ background: map[flow.from] }}
                  />
                  <span className="flex-1">
                    {flow.from} → {flow.to}
                  </span>
                  <span className="tabular-nums">{flow.moments.length}</span>
                  <span className="w-14 text-end tabular-nums text-muted-foreground">
                    {percent(flow.share)}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
