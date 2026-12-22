import {
  ChevronDown,
  Share,
  FileJson,
  Video,
  Settings,
  Activity,
  Flame,
  LayoutGrid,
  PenTool,
  PieChart,
  Target,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { WindowsWindowControls } from '@/components/titlebar/WindowsWindowControls'
import { usePlatform } from '@/hooks/use-platform'
import { useProjectStore } from '@/shared/stores/projectStore'
import { VideoExportDialog } from '@/features/export/components/VideoExportDialog'
import { DataExportDialog } from '@/features/export/components/DataExportDialog'
import { ProjectSettingsDialog } from '@/features/project/components/ProjectSettingsDialog'
import { ReliabilityDialog } from '@/features/analysis/components/ReliabilityDialog'
import { DescriptiveStatsDialog } from '@/features/analysis/components/DescriptiveStatsDialog'
import { EventDistributionDialog } from '@/features/analysis/components/EventDistributionDialog'
import { PhysicalMetricsDialog } from '@/features/analysis/components/PhysicalMetricsDialog'
import { PlayerHeatmapDialog } from '@/features/analysis/components/PlayerHeatmapDialog'
import { openCodeWindow } from '@/lib/code-window'
import { openTelestrationWindow } from '@/lib/telestration'

type MenuAlign = 'start' | 'end'

interface SettingsMenuProps {
  align: MenuAlign
  onProjectSettings: () => void
  onReliability: () => void
}

function SettingsMenu({
  align,
  onProjectSettings,
  onReliability,
}: SettingsMenuProps) {
  const { t } = useTranslation()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground hover:text-foreground"
          title={t('header.settingsTools')}
        >
          <Settings className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className="w-56 bg-panel border-border text-foreground"
      >
        <DropdownMenuLabel>{t('header.settingsTools')}</DropdownMenuLabel>
        <DropdownMenuSeparator className="bg-panel-raised" />

        <DropdownMenuItem
          onClick={onProjectSettings}
          className="focus:bg-panel-hover focus:text-foreground cursor-pointer"
        >
          <Settings className="mr-2 h-4 w-4" />
          <span>{t('header.projectSettings')}</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={onReliability}
          className="focus:bg-panel-hover focus:text-foreground cursor-pointer"
        >
          <span className="h-4 w-4 mr-2 flex items-center justify-center text-sm font-bold leading-none shrink-0 select-none">
            κ
          </span>
          <span>{t('header.reliabilityAnalysis')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface AnalysisMenuProps {
  align: MenuAlign
  onDescriptiveStats: () => void
  onEventDistribution: () => void
  onPhysicalMetrics: () => void
  onHeatmap: () => void
}

function AnalysisMenu({
  align,
  onDescriptiveStats,
  onEventDistribution,
  onPhysicalMetrics,
  onHeatmap,
}: AnalysisMenuProps) {
  const { t } = useTranslation()
  const tools = [
    {
      Icon: PieChart,
      name: t('analysis.descriptiveStats.title'),
      open: onDescriptiveStats,
    },
    {
      Icon: Target,
      name: t('analysis.eventDistribution.title'),
      open: onEventDistribution,
    },
    {
      Icon: Activity,
      name: t('analysis.metrics.title'),
      open: onPhysicalMetrics,
    },
    { Icon: Flame, name: t('analysis.heatmap.title'), open: onHeatmap },
  ]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
        >
          {t('header.analysis')}
          <ChevronDown className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className="w-52 bg-panel border-border text-foreground"
      >
        {tools.map(({ Icon, name, open }) => (
          <DropdownMenuItem
            key={name}
            onClick={open}
            className="focus:bg-panel-hover focus:text-foreground cursor-pointer"
          >
            <Icon className="me-2 h-4 w-4" />
            <span>{name}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface ExportMenuProps {
  align: MenuAlign
  onVideoExport: () => void
  onDataExport: () => void
}

function ExportMenu({ align, onVideoExport, onDataExport }: ExportMenuProps) {
  const { t } = useTranslation()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-8 w-8 text-muted-foreground hover:text-foreground"
          title={t('header.export')}
        >
          <Share className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={align}
        className="w-48 bg-panel border-border text-foreground"
      >
        <DropdownMenuLabel>{t('header.export')}</DropdownMenuLabel>
        <DropdownMenuSeparator className="bg-panel-raised" />
        <DropdownMenuItem
          onClick={onVideoExport}
          className="focus:bg-panel-hover focus:text-foreground cursor-pointer"
        >
          <Video className="mr-2 h-4 w-4" />
          <span>{t('header.videoExport')}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={onDataExport}
          className="focus:bg-panel-hover focus:text-foreground cursor-pointer"
        >
          <FileJson className="mr-2 h-4 w-4" />
          <span>{t('header.dataExport')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export function AppHeader() {
  const { t } = useTranslation()
  const platform = usePlatform()
  const currentProject = useProjectStore(state => state.currentProject)
  const [videoExportOpen, setVideoExportOpen] = useState(false)
  const [dataExportOpen, setDataExportOpen] = useState(false)
  const [projectSettingsOpen, setProjectSettingsOpen] = useState(false)
  const [reliabilityOpen, setReliabilityOpen] = useState(false)
  const [physicalMetricsOpen, setPhysicalMetricsOpen] = useState(false)
  const [descriptiveStatsOpen, setDescriptiveStatsOpen] = useState(false)
  const [eventDistributionOpen, setEventDistributionOpen] = useState(false)
  const [heatmapOpen, setHeatmapOpen] = useState(false)

  // macOS docks the menus to the right (align=end); Windows/Linux to the left (align=start).
  const menuAlign: MenuAlign = platform === 'macos' ? 'end' : 'start'

  const settingsMenu = (
    <SettingsMenu
      align={menuAlign}
      onProjectSettings={() => setProjectSettingsOpen(true)}
      onReliability={() => setReliabilityOpen(true)}
    />
  )

  const analysisMenu = (
    <AnalysisMenu
      align={menuAlign}
      onDescriptiveStats={() => setDescriptiveStatsOpen(true)}
      onEventDistribution={() => setEventDistributionOpen(true)}
      onPhysicalMetrics={() => setPhysicalMetricsOpen(true)}
      onHeatmap={() => setHeatmapOpen(true)}
    />
  )

  const exportMenu = (
    <ExportMenu
      align={menuAlign}
      onVideoExport={() => setVideoExportOpen(true)}
      onDataExport={() => setDataExportOpen(true)}
    />
  )

  return (
    <header
      data-tauri-drag-region
      className="flex h-9 items-center justify-between border-b border-border bg-app-chrome px-3 select-none"
    >
      {/* Left Group */}
      <div className="flex items-center" data-tauri-drag-region>
        {/* macOS: Native traffic lights are handled by titleBarStyle overlay.
            no-drag applies -webkit-app-region: no-drag (via App.css rule) to
            punch a hole in the header's drag region, letting macOS receive
            click events for the native traffic light buttons. */}
        {platform === 'macos' && <div className="w-[72px] shrink-0 no-drag" />}

        {/* Windows/Linux: Analysis, Settings & Export on left */}
        {platform !== 'macos' && (
          <div className="flex items-center gap-1 me-2">
            {analysisMenu}
            {settingsMenu}
            {exportMenu}
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
              title={t('menu.codeWindow', { defaultValue: 'Code Window' })}
              onClick={() => openCodeWindow()}
            >
              <LayoutGrid className="h-4 w-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-muted-foreground hover:text-foreground"
              title={t('menu.telestration', { defaultValue: 'Telestration' })}
              onClick={() => openTelestrationWindow()}
            >
              <PenTool className="h-4 w-4" />
            </Button>
          </div>
        )}

        {currentProject && (
          <div className="flex items-center animate-in fade-in slide-in-from-left-2 duration-300">
            <div className="h-4 w-px bg-panel-raised mx-3" />
            <div className="flex items-center px-3 py-1 bg-panel-raised/50 rounded-md border border-divider-strong/50">
              <span className="text-xs font-medium text-muted-foreground select-text">
                {currentProject.name}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Right Group */}
      <div className="flex items-center gap-1">
        {platform === 'macos' && (
          <div className="flex items-center gap-1 me-2">
            {analysisMenu}
            {settingsMenu}
            {exportMenu}
          </div>
        )}

        {platform === 'windows' && <WindowsWindowControls />}
      </div>

      <VideoExportDialog
        open={videoExportOpen}
        onOpenChange={setVideoExportOpen}
      />
      <DataExportDialog
        open={dataExportOpen}
        onOpenChange={setDataExportOpen}
      />
      <ProjectSettingsDialog
        open={projectSettingsOpen}
        onOpenChange={setProjectSettingsOpen}
      />
      <ReliabilityDialog
        open={reliabilityOpen}
        onOpenChange={setReliabilityOpen}
      />
      <DescriptiveStatsDialog
        open={descriptiveStatsOpen}
        onOpenChange={setDescriptiveStatsOpen}
      />
      <EventDistributionDialog
        open={eventDistributionOpen}
        onOpenChange={setEventDistributionOpen}
      />
      <PhysicalMetricsDialog
        open={physicalMetricsOpen}
        onOpenChange={setPhysicalMetricsOpen}
      />
      <PlayerHeatmapDialog open={heatmapOpen} onOpenChange={setHeatmapOpen} />
    </header>
  )
}
