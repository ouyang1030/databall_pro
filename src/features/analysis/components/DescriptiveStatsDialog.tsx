import { useState, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { PieChart, GitMerge, AlertCircle } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Switch } from '@/components/ui/switch'
import { Slider } from '@/components/ui/slider'

import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'

import { buildSunburstData, buildSankeyData } from '../utils/stats'
import { SunburstChart } from './SunburstChart'
import { TransitionSankey } from './TransitionSankey'

interface DescriptiveStatsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

type TimeScope =
  | 'all'
  | 'fh'
  | 'sh'
  | '0-15'
  | '15-30'
  | '30-45'
  | '45-60'
  | '60-75'
  | '75-90'

function getTimeRangeSeconds(scope: TimeScope): [number, number] | null {
  switch (scope) {
    case 'all':
      return null
    case 'fh':
      return [0, 45 * 60]
    case 'sh':
      return [45 * 60, 120 * 60]
    case '0-15':
      return [0, 15 * 60]
    case '15-30':
      return [15 * 60, 30 * 60]
    case '30-45':
      return [30 * 60, 45 * 60]
    case '45-60':
      return [45 * 60, 60 * 60]
    case '60-75':
      return [60 * 60, 75 * 60]
    case '75-90':
      return [75 * 60, 120 * 60]
  }
}

export function DescriptiveStatsDialog({
  open,
  onOpenChange,
}: DescriptiveStatsDialogProps) {
  const { t } = useTranslation()
  const annotations = useAnnotationStore(state => state.annotations)
  const fps = usePlaybackStore(state => state.fps)
  const layout = useCodeWindowStore(state => state.layout)
  const currentProject = useProjectStore(state => state.currentProject)

  const [timeScope, setTimeScope] = useState<TimeScope>('all')
  const [metric, setMetric] = useState<'frequency' | 'duration'>('frequency')

  // Sankey specific
  const [sankeyLevel, setSankeyLevel] = useState<
    'category' | 'subcategory' | 'label'
  >('category')
  const [mergeLoops, setMergeLoops] = useState(true)
  const [maxGapSec, setMaxGapSec] = useState(60)

  // Memoized filtered annotations based on time scope
  const filteredAnnotations = useMemo(() => {
    const range = getTimeRangeSeconds(timeScope)
    if (!range) return annotations

    const [startSec, endSec] = range
    return annotations.filter(ann => {
      const annStartSec = ann.startFrame / fps
      return annStartSec >= startSec && annStartSec < endSec
    })
  }, [annotations, timeScope, fps])

  // Sunburst data
  const sunburstData = useMemo(() => {
    return buildSunburstData(filteredAnnotations, metric)
  }, [filteredAnnotations, metric])

  // Sankey data
  const sankeyData = useMemo(() => {
    return buildSankeyData(
      filteredAnnotations,
      maxGapSec,
      fps,
      sankeyLevel,
      mergeLoops
    )
  }, [filteredAnnotations, maxGapSec, fps, sankeyLevel, mergeLoops])

  // Extract color mapping from Code Window Layout
  const colorMap = useMemo(() => {
    const map: Record<string, string> = {}
    if (!layout) return map
    for (const btn of layout.buttons) {
      if (btn.category && !map[btn.category]) map[btn.category] = btn.color
      if (btn.subcategory && !map[btn.subcategory])
        map[btn.subcategory] = btn.color
      if (btn.label && !map[btn.label]) map[btn.label] = btn.color
    }
    return map
  }, [layout])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[900px] max-h-[85vh] overflow-y-auto flex flex-col">
        <DialogHeader>
          <div className="flex items-center justify-between">
            <DialogTitle className="flex items-center gap-2">
              <PieChart className="h-5 w-5" />
              {t('analysis.descriptiveStats.title', {
                defaultValue: 'Descriptive Statistics',
              })}
            </DialogTitle>
            {/* Time Scope Filter */}
            {currentProject && (
              <div className="flex items-center gap-3 mr-6">
                <Label className="text-xs text-zinc-500 whitespace-nowrap">
                  {t('analysis.descriptiveStats.timeScope', {
                    defaultValue: 'Time Filter',
                  })}
                </Label>
                <Select
                  value={timeScope}
                  onValueChange={v => setTimeScope(v as TimeScope)}
                >
                  <SelectTrigger className="h-8 w-[140px] text-xs bg-zinc-900 border-zinc-700">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-zinc-900 border-zinc-700">
                    <SelectItem value="all">
                      {t(
                        'analysis.descriptiveStats.timeFilters.fullMatch',
                        'Full Match'
                      )}
                    </SelectItem>
                    <SelectItem value="fh">
                      {t(
                        'analysis.descriptiveStats.timeFilters.firstHalf',
                        "First Half (0-45')"
                      )}
                    </SelectItem>
                    <SelectItem value="sh">
                      {t(
                        'analysis.descriptiveStats.timeFilters.secondHalf',
                        "Second Half (45-90')"
                      )}
                    </SelectItem>
                    <SelectItem value="0-15">{"0' - 15'"}</SelectItem>
                    <SelectItem value="15-30">{"15' - 30'"}</SelectItem>
                    <SelectItem value="30-45">{"30' - 45'"}</SelectItem>
                    <SelectItem value="45-60">{"45' - 60'"}</SelectItem>
                    <SelectItem value="60-75">{"60' - 75'"}</SelectItem>
                    <SelectItem value="75-90">{"75' - 90+'"}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <DialogDescription>
            {t('analysis.descriptiveStats.description', {
              defaultValue:
                'Visualize hierarchical distributions and chronological transitions of all match labels.',
            })}
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue="sunburst" className="flex-1 flex flex-col min-h-0">
          <TabsList className="bg-zinc-900/50 border border-zinc-800 w-[400px] grid grid-cols-2">
            <TabsTrigger
              value="sunburst"
              className="text-xs data-[state=active]:bg-zinc-800"
            >
              <PieChart className="w-3.5 h-3.5 mr-2" />
              {t('analysis.descriptiveStats.sunburst', {
                defaultValue: 'Sunburst Chart',
              })}
            </TabsTrigger>
            <TabsTrigger
              value="sankey"
              className="text-xs data-[state=active]:bg-zinc-800"
            >
              <GitMerge className="w-3.5 h-3.5 mr-2" />
              {t('analysis.descriptiveStats.sankey', {
                defaultValue: 'Transition Sankey',
              })}
            </TabsTrigger>
          </TabsList>

          {/* SUNBURST TAB */}
          <TabsContent
            value="sunburst"
            className="flex-1 flex flex-col items-center justify-center p-4 min-h-0"
          >
            <div className="w-full flex items-center justify-between mb-2 border-b border-zinc-800 pb-2">
              <span className="text-xs text-zinc-500">
                {t('analysis.descriptiveStats.sampleSize', {
                  count: filteredAnnotations.length,
                  defaultValue: `${filteredAnnotations.length} annotations in scope`,
                })}
              </span>
              <Select
                value={metric}
                onValueChange={v => setMetric(v as 'frequency' | 'duration')}
              >
                <SelectTrigger className="h-8 w-[140px] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="bg-zinc-900 border-zinc-700">
                  <SelectItem value="frequency">
                    {t(
                      'analysis.descriptiveStats.metrics.frequency',
                      'Frequency (Count)'
                    )}
                  </SelectItem>
                  <SelectItem value="duration">
                    {t(
                      'analysis.descriptiveStats.metrics.duration',
                      'Duration (Time)'
                    )}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex-1 w-full max-w-[500px] aspect-square min-h-[400px] flex items-center justify-center pt-6">
              {filteredAnnotations.length === 0 ? (
                <div className="flex items-center gap-2 text-zinc-400">
                  <AlertCircle className="h-5 w-5" />
                  <span>
                    {t('analysis.descriptiveStats.noData', {
                      defaultValue: 'Insufficient data for the selected scope.',
                    })}
                  </span>
                </div>
              ) : (
                <SunburstChart
                  data={sunburstData}
                  width={450}
                  height={450}
                  metric={metric}
                  fps={fps}
                />
              )}
            </div>
          </TabsContent>

          {/* SANKEY TAB */}
          <TabsContent value="sankey" className="flex-1 flex flex-col min-h-0">
            <div className="w-full flex items-center gap-4 mb-2 border-b border-zinc-800 pb-2">
              {/* Level Select */}
              <div className="flex items-center gap-2">
                <Label className="text-xs text-zinc-400">
                  {t(
                    'analysis.descriptiveStats.sankey.granularity',
                    'Node Granularity:'
                  )}
                </Label>
                <Select
                  value={sankeyLevel}
                  onValueChange={v =>
                    setSankeyLevel(v as 'category' | 'subcategory' | 'label')
                  }
                >
                  <SelectTrigger className="h-8 w-[130px] text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-zinc-900 border-zinc-700">
                    <SelectItem value="category">
                      {t('analysis.filter.category', 'Category')}
                    </SelectItem>
                    <SelectItem value="subcategory">
                      {t('analysis.filter.subcategory', 'Subcategory')}
                    </SelectItem>
                    <SelectItem value="label">
                      {t('analysis.filter.label', 'Label')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Max Gap Threshold */}
              <div className="flex items-center gap-2 flex-1 ml-4">
                <Label className="text-xs text-zinc-400 whitespace-nowrap">
                  {t(
                    'analysis.descriptiveStats.sankey.threshold',
                    'Max Gap Threshold'
                  )}{' '}
                  ({maxGapSec}s)
                </Label>
                <Slider
                  value={[maxGapSec]}
                  min={5}
                  max={120}
                  step={5}
                  onValueChange={v => setMaxGapSec(v[0] ?? maxGapSec)}
                  className="max-w-[150px]"
                />
              </div>

              {/* Merge Self Loops */}
              <div className="flex items-center gap-2 ml-auto">
                <Switch
                  checked={mergeLoops}
                  onCheckedChange={setMergeLoops}
                  id="merge-loops"
                />
                <Label
                  htmlFor="merge-loops"
                  className="text-xs text-zinc-400 cursor-pointer"
                >
                  {t(
                    'analysis.descriptiveStats.sankey.mergeLoops',
                    'Merge Self Loops'
                  )}
                </Label>
              </div>
            </div>

            {filteredAnnotations.length === 0 ? (
              <div className="flex-1 flex items-center gap-2 justify-center text-zinc-400">
                <AlertCircle className="h-5 w-5" />
                <span>
                  {t('analysis.descriptiveStats.noData', {
                    defaultValue: 'Insufficient data for the selected scope.',
                  })}
                </span>
              </div>
            ) : sankeyData.nodes.length < 2 || sankeyData.links.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-zinc-500 text-sm">
                {t(
                  'analysis.descriptiveStats.sankey.insufficientData',
                  'Insufficient transition data at this granularity/threshold.'
                )}
              </div>
            ) : (
              <div className="flex-1 min-h-[400px] mt-4 w-full">
                <TransitionSankey
                  data={sankeyData}
                  width="100%"
                  height={500}
                  colorMap={colorMap}
                />
              </div>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
