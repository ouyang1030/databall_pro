import { Share, FileJson, Video, Settings, Activity, Flame, LayoutGrid } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'

import { WindowsWindowControls } from '@/components/titlebar/WindowsWindowControls'
import { usePlatform } from '@/hooks/use-platform'
import { useProjectStore } from '@/shared/stores/projectStore'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { VideoExportDialog } from '@/features/export/components/VideoExportDialog'
import { DataExportDialog } from '@/features/export/components/DataExportDialog'
import { ProjectSettingsDialog } from '@/features/project/components/ProjectSettingsDialog'
import { ReliabilityDialog } from '@/features/analysis/components/ReliabilityDialog'
import { PhysicalMetricsDialog } from '@/features/analysis/components/PhysicalMetricsDialog'
import { PlayerHeatmapDialog } from '@/features/analysis/components/PlayerHeatmapDialog'
import { useState } from 'react'
import { openCodeWindow } from '@/lib/code-window'

export function AppHeader() {
  const { t } = useTranslation()
  const platform = usePlatform()
  const currentProject = useProjectStore(state => state.currentProject)
  const [videoExportOpen, setVideoExportOpen] = useState(false)
  const [dataExportOpen, setDataExportOpen] = useState(false)
  const [projectSettingsOpen, setProjectSettingsOpen] = useState(false)
  const [reliabilityOpen, setReliabilityOpen] = useState(false)
  const [physicalMetricsOpen, setPhysicalMetricsOpen] = useState(false)
  const [heatmapOpen, setHeatmapOpen] = useState(false)

  return (
    <header
      data-tauri-drag-region
      className="flex h-10 items-center justify-between border-b border-zinc-800 bg-zinc-900/50 px-3 select-none"
    >
      {/* Left Group */}
      <div className="flex items-center" data-tauri-drag-region>
        {/* macOS: Native traffic lights are handled by titleBarStyle overlay.
            no-drag applies -webkit-app-region: no-drag (via App.css rule) to
            punch a hole in the header's drag region, letting macOS receive
            click events for the native traffic light buttons. */}
        {platform === 'macos' && (
          <div className="w-[72px] shrink-0 no-drag" />
        )}

        {/* Windows/Linux: Settings & Export on left */}
        {platform !== 'macos' && (
          <div className="flex items-center gap-1 me-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-zinc-400 hover:text-zinc-100"
                >
                  <Settings className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="w-56 bg-zinc-900 border-zinc-800 text-zinc-200"
              >
                <DropdownMenuLabel>
                  {t('header.settingsTools')}
                </DropdownMenuLabel>
                <DropdownMenuSeparator className="bg-zinc-800" />

                <DropdownMenuItem
                  onClick={() => setProjectSettingsOpen(true)}
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <Settings className="mr-2 h-4 w-4" />
                  <span>{t('header.projectSettings')}</span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  asChild
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <div
                    onClick={e => {
                      e.preventDefault()
                      setReliabilityOpen(true)
                    }}
                    className="flex items-center w-full"
                  >
                    <div className="h-5 w-5 mr-2 flex items-center justify-center">
                      <span className="font-bold text-base">κ</span>
                    </div>
                    <span>{t('header.reliabilityAnalysis')}</span>
                  </div>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={() => setPhysicalMetricsOpen(true)}
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <Activity className="mr-2 h-4 w-4" />
                  <span>{t('header.physicalMetrics')}</span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={() => setHeatmapOpen(true)}
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <Flame className="mr-2 h-4 w-4" />
                  <span>{t('header.playerHeatmap')}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-zinc-400 hover:text-zinc-100"
                  title={t('header.export')}
                >
                  <Share className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="w-48 bg-zinc-900 border-zinc-800 text-zinc-200"
              >
                <DropdownMenuLabel>{t('header.export')}</DropdownMenuLabel>
                <DropdownMenuSeparator className="bg-zinc-800" />
                <DropdownMenuItem
                  onClick={() => setVideoExportOpen(true)}
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <Video className="mr-2 h-4 w-4" />
                  <span>{t('header.videoExport')}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setDataExportOpen(true)}
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <FileJson className="mr-2 h-4 w-4" />
                  <span>{t('header.dataExport')}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 text-zinc-400 hover:text-zinc-100"
              title={t('menu.codeWindow', { defaultValue: 'Code Window' })}
              onClick={() => openCodeWindow()}
            >
              <LayoutGrid className="h-4 w-4" />
            </Button>
          </div>
        )}

        {/* Project Context */}
        {currentProject && (
          <div className="flex items-center animate-in fade-in slide-in-from-left-2 duration-300">
            <div className="h-4 w-px bg-zinc-800 mx-3" />
            <div className="flex items-center px-3 py-1 bg-zinc-800/50 rounded-md border border-zinc-700/50">
              <span className="text-xs font-medium text-zinc-400 select-text">
                {currentProject.name}
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Right Group */}
      <div className="flex items-center gap-1">
        {/* macOS: Settings & Export on right */}
        {platform === 'macos' && (
          <div className="flex items-center gap-1 me-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-zinc-400 hover:text-zinc-100"
                >
                  <Settings className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-56 bg-zinc-900 border-zinc-800 text-zinc-200"
              >
                <DropdownMenuLabel>
                  {t('header.settingsTools')}
                </DropdownMenuLabel>
                <DropdownMenuSeparator className="bg-zinc-800" />

                <DropdownMenuItem
                  onClick={() => setProjectSettingsOpen(true)}
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <Settings className="mr-2 h-4 w-4" />
                  <span>{t('header.projectSettings')}</span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  asChild
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <div
                    onClick={e => {
                      e.preventDefault()
                      setReliabilityOpen(true)
                    }}
                    className="flex items-center w-full"
                  >
                    <div className="h-5 w-5 mr-2 flex items-center justify-center">
                      <span className="font-bold text-base">κ</span>
                    </div>
                    <span>{t('header.reliabilityAnalysis')}</span>
                  </div>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={() => setPhysicalMetricsOpen(true)}
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <Activity className="mr-2 h-4 w-4" />
                  <span>{t('header.physicalMetrics')}</span>
                </DropdownMenuItem>

                <DropdownMenuItem
                  onClick={() => setHeatmapOpen(true)}
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <Flame className="mr-2 h-4 w-4" />
                  <span>{t('header.playerHeatmap')}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-8 text-zinc-400 hover:text-zinc-100"
                  title={t('header.export')}
                >
                  <Share className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-48 bg-zinc-900 border-zinc-800 text-zinc-200"
              >
                <DropdownMenuLabel>{t('header.export')}</DropdownMenuLabel>
                <DropdownMenuSeparator className="bg-zinc-800" />
                <DropdownMenuItem
                  onClick={() => setVideoExportOpen(true)}
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <Video className="mr-2 h-4 w-4" />
                  <span>{t('header.videoExport')}</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => setDataExportOpen(true)}
                  className="focus:bg-zinc-800 focus:text-zinc-100 cursor-pointer"
                >
                  <FileJson className="mr-2 h-4 w-4" />
                  <span>{t('header.dataExport')}</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        {/* Windows: Window Controls on right */}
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
      <PhysicalMetricsDialog
        open={physicalMetricsOpen}
        onOpenChange={setPhysicalMetricsOpen}
      />
      <PlayerHeatmapDialog open={heatmapOpen} onOpenChange={setHeatmapOpen} />
    </header>
  )
}
