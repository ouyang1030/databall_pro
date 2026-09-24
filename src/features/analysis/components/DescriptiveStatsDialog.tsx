import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PieChart, GitMerge, AlertCircle } from 'lucide-react'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AdaptiveDialogContent } from '@/shared/components/AdaptiveDialog'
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
import { createTagColors } from '../utils/tagColors'
import { SunburstChart } from './SunburstChart'
import { TransitionSankey } from './TransitionSankey'
import { presentationTimeOfFrame } from '@/features/vfx/lib/frameNav'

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
  const frameIndex = usePlaybackStore(state => state.frameIndex)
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

  // Filtered annotations based on time scope
  const filteredAnnotations = (() => {
    const range = getTimeRangeSeconds(timeScope)
    if (!range) return annotations

    const [startSec, endSec] = range
    return annotations.filter(ann => {
      const annStartSec = presentationTimeOfFrame(frameIndex, ann.startFrame)
      return annStartSec >= startSec && annStartSec < endSec
    })
  })()

  // Sunburst data
  const sunburstData = buildSunburstData(filteredAnnotations, metric)

  // Sankey data
  const sankeyData = buildSankeyData(
    filteredAnnotations,
    maxGapSec,
    fps,
    sankeyLevel,
    mergeLoops
  )

  const tagColors = createTagColors(layout?.buttons ?? [])

  // Extract color mapping from Code Window Layout for the Sankey.
  const colorMap = (() => {
    const map: Record<string, string> = {}
    if (!layout) return map
    for (const btn of layout.buttons) {
      if (btn.category && !map[btn.category]) map[btn.category] = btn.color
      if (btn.subcategory && !map[btn.subcategory])
        map[btn.subcategory] = btn.color
      if (btn.label && !map[btn.label]) map[btn.label] = btn.color
    }
    return map
  })()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={900}
        header={
          <DialogHeader>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <DialogTitle className="flex items-center gap-2">
                <PieChart className="h-5 w-5" />
                {t('analysis.descriptiveStats.title', {
                  defaultValue: 'Descriptive Statistics',
                })}
              </DialogTitle>
              {/* Time Scope Filter */}
              {currentProject && (
                <div className="flex flex-wrap items-center gap-3">
                  <Label className="text-xs text-foreground-subtle whitespace-nowrap">
                    {t('analysis.descriptiveStats.timeScope', {
                      defaultValue: 'Time Filter',
                    })}
                  </Label>
                  <Select
                    value={timeScope}
                    onValueChange={v => setTimeScope(v as TimeScope)}
                  >
                    <SelectTrigger className="h-8 w-[140px] text-xs bg-panel border-divider-strong">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-panel border-divider-strong">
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
        }
      >
        <Tabs defaultValue="sunburst" className="flex-1 flex flex-col min-h-0">
          <TabsList className="bg-panel/50 border border-border w-full max-w-[400px] grid grid-cols-2">
            <TabsTrigger
              value="sunburst"
              className="text-xs data-[state=active]:bg-panel-raised"
            >
              <PieChart className="w-3.5 h-3.5 me-2" />
              {t('analysis.descriptiveStats.sunburst', {
                defaultValue: 'Sunburst Chart',
              })}
            </TabsTrigger>
            <TabsTrigger
              value="sankey"
              className="text-xs data-[state=active]:bg-panel-raised"
            >
              <GitMerge className="w-3.5 h-3.5 me-2" />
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
            <div className="w-full flex flex-wrap items-center justify-between gap-3 mb-2 border-b border-border pb-2">
              <span className="text-xs text-foreground-subtle">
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
                <SelectContent className="bg-panel border-divider-strong">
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
            <div className="w-full max-w-[450px] aspect-square flex items-center justify-center pt-6">
              {filteredAnnotations.length === 0 ? (
                <div className="flex items-center gap-2 text-muted-foreground">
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
                  colorForPath={tagColors.forPath}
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
            <div className="w-full flex flex-wrap items-center gap-4 mb-2 border-b border-border pb-2">
              {/* Level Select */}
              <div className="flex items-center gap-2">
                <Label className="text-xs text-muted-foreground">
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
                  <SelectContent className="bg-panel border-divider-strong">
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
              <div className="flex min-w-[min(100%,250px)] flex-1 flex-wrap items-center gap-2">
                <Label className="text-xs text-muted-foreground whitespace-nowrap">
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
              <div className="flex items-center gap-2 ms-auto">
                <Switch
                  checked={mergeLoops}
                  onCheckedChange={setMergeLoops}
                  id="merge-loops"
                />
                <Label
                  htmlFor="merge-loops"
                  className="text-xs text-muted-foreground cursor-pointer"
                >
                  {t(
                    'analysis.descriptiveStats.sankey.mergeLoops',
                    'Merge Self Loops'
                  )}
                </Label>
              </div>
            </div>

            {filteredAnnotations.length === 0 ? (
              <div className="flex-1 flex items-center gap-2 justify-center text-muted-foreground">
                <AlertCircle className="h-5 w-5" />
                <span>
                  {t('analysis.descriptiveStats.noData', {
                    defaultValue: 'Insufficient data for the selected scope.',
                  })}
                </span>
              </div>
            ) : sankeyData.nodes.length < 2 || sankeyData.links.length === 0 ? (
              <div className="flex-1 flex items-center justify-center text-foreground-subtle text-sm">
                {t(
                  'analysis.descriptiveStats.sankey.insufficientData',
                  'Insufficient transition data at this granularity/threshold.'
                )}
              </div>
            ) : (
              <div className="mt-4 w-full min-w-0 overflow-x-auto">
                <div className="min-w-[600px]">
                  <TransitionSankey
                    data={sankeyData}
                    width="100%"
                    height={500}
                    colorMap={colorMap}
                  />
                </div>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </AdaptiveDialogContent>
    </Dialog>
  )
}
