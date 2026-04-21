import { useState, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderOpen, Loader2 } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useLiveStore } from '@/store/live-store'
import { useCreateProject } from '../hooks/useCreateProject'
import { getPlatform } from '@/hooks/use-platform'
import { commands } from '@/lib/tauri-bindings'
import type { CameraDevice, CaptureSource } from '@/lib/bindings'
import { logger } from '@/lib/logger'

type SourceTab = 'network' | 'device'

export function NewLiveProjectDialog() {
  const { t } = useTranslation()
  const newLiveProjectDialogOpen = useProjectStore(state => state.newLiveProjectDialogOpen)
  const setNewLiveProjectDialogOpen = useProjectStore(state => state.setNewLiveProjectDialogOpen)
  const { isCreating, selectProjectDir, createProject } = useCreateProject()

  // Project Fields
  const [name, setName] = useState('')
  const [baseDir, setBaseDir] = useState('')

  const separator = getPlatform() === 'windows' ? '\\' : '/'
  // Recompute the actual project dir whenever name or baseDir changes
  const projectDir = baseDir && name.trim() ? `${baseDir}${separator}${name.trim()}` : baseDir

  // Live Fields
  const [activeTab, setActiveTab] = useState<SourceTab>('network')
  const [networkUrl, setNetworkUrl] = useState('')
  const [devices, setDevices] = useState<CameraDevice[]>([])
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null)
  const [isDiscovering, setIsDiscovering] = useState(false)
  const [isStartingCapture, setIsStartingCapture] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Discover devices when tab selected
  useEffect(() => {
    if (activeTab === 'device' && newLiveProjectDialogOpen) {
      discoverDevices()
    }
  }, [activeTab, newLiveProjectDialogOpen])

  // Reset state when dialog closes/opens
  useEffect(() => {
    if (newLiveProjectDialogOpen) {
      setName('')
      setBaseDir('')
      setNetworkUrl('')
      setError(null)
      setIsStartingCapture(false)
    }
  }, [newLiveProjectDialogOpen])

  const discoverDevices = async () => {
    setIsDiscovering(true)
    setError(null)
    try {
      const result = await commands.discoverLocalCameras()
      if (result.status === 'ok') {
        setDevices(result.data)
        if (result.data.length > 0 && !selectedDeviceId) {
          setSelectedDeviceId(result.data[0]?.id ?? null)
        }
        if (result.data.length === 0) {
          setError('No video capture devices found. Please connect a camera or capture card.')
        }
      } else {
        setError(result.error.message)
      }
    } catch (e) {
      setError(`Device discovery failed: ${e}`)
    } finally {
      setIsDiscovering(false)
    }
  }

  const handleSelectProjectDir = async () => {
    const path = await selectProjectDir()
    if (path) {
      setBaseDir(path)
    }
  }

  const handleCreateAndStart = async () => {
    if (!name.trim() || !projectDir) return

    setIsStartingCapture(true)
    setError(null)

    // Build source
    let source: CaptureSource
    if (activeTab === 'network') {
      if (!networkUrl.trim()) {
        setError('Please enter a stream URL')
        setIsStartingCapture(false)
        return
      }
      source = { type: 'NetworkStream', url: networkUrl.trim() }
    } else {
      if (!selectedDeviceId) {
        setError('Please select a capture device')
        setIsStartingCapture(false)
        return
      }
      source = { type: 'LocalDevice', device_id: selectedDeviceId }
    }

    // Determine output path inside project dir
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    const outputPath = `${projectDir}${separator}live_${timestamp}.mp4`

    // Tracks whether FFmpeg is already running. If a later step (createProject)
    // fails, we must tell the backend to stop — otherwise the camera keeps
    // recording with no UI to control it.
    let captureStarted = false

    try {
      // 1. Create the project directory if it doesn't exist
      const { mkdir } = await import('@tauri-apps/plugin-fs')
      try {
        await mkdir(projectDir, { recursive: true })
      } catch (e) {
        logger.warn('Mkdir failed, ignoring (might exist)', { dir: projectDir, err: e })
      }

      // 2. Start Live Capture natively
      useLiveStore.getState().setStatus('starting')
      const captureResult = await commands.startLiveCapture(source, outputPath)

      if (captureResult.status !== 'ok') {
        throw new Error(captureResult.error.message)
      }
      captureStarted = true

      // Hook up HLS stream via LiveStore
      const session = captureResult.data
      useLiveStore.getState().setSession(session.hls_url, session.recording_path)
      // Persist source + dir so auto-reconnect can restart capture if FFmpeg crashes
      useLiveStore.getState().setReconnectParams(source, projectDir)

      // 3. Create the Database/Project using the expected new video file
      // Now that the file is touched by Rust beforehand, creating the project initializes it safely.
      const project = await createProject({
        name: name.trim(),
        videoPath: outputPath,
        schemePath: null,
        projectDir,
      })

      if (project) {
        setNewLiveProjectDialogOpen(false)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(`Failed to start capture: ${msg}`)

      // Roll back backend state if capture was already running when the error hit.
      if (captureStarted) {
        try {
          await commands.stopLiveCapture()
        } catch (stopErr) {
          logger.warn('Failed to stop capture after error', { error: stopErr })
        }
      }
      useLiveStore.getState().reset()
    } finally {
      setIsStartingCapture(false)
    }
  }

  const isValid = name.trim() && projectDir && (activeTab === 'network' ? networkUrl.trim() : selectedDeviceId)
  const isWorking = isCreating || isStartingCapture

  return (
    <Dialog open={newLiveProjectDialogOpen} onOpenChange={setNewLiveProjectDialogOpen}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>New Live Project</DialogTitle>
          <DialogDescription>Start a new project capturing live video.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-4">
          {/* Project Name */}
          <div className="grid gap-2">
            <Label htmlFor="live-name">{t('newProject.projectName')}</Label>
            <Input
              id="live-name"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="e.g. World Cup Final 2026"
              disabled={isWorking}
            />
          </div>

          {/* Project Location */}
          <div className="grid gap-2">
            <Label htmlFor="live-location">{t('newProject.projectLocation')}</Label>
            <div className="flex gap-2">
              <Input
                id="live-location"
                value={projectDir}
                readOnly
                placeholder={t('newProject.locationPlaceholder')}
                className="flex-1"
                disabled={isWorking}
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={handleSelectProjectDir}
                disabled={isWorking}
              >
                <FolderOpen className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {/* Live Capture Tabs */}
          <div className="flex gap-2 p-1 bg-zinc-900 rounded-lg border border-zinc-800">
            <Button
              variant={activeTab === 'network' ? 'secondary' : 'ghost'}
              className="flex-1 h-8 text-sm"
              onClick={() => setActiveTab('network')}
              disabled={isWorking}
            >
              🌐 Network Stream
            </Button>
            <Button
              variant={activeTab === 'device' ? 'secondary' : 'ghost'}
              className="flex-1 h-8 text-sm"
              onClick={() => setActiveTab('device')}
              disabled={isWorking}
            >
              📹 Capture Device
            </Button>
          </div>

          {/* Network Input */}
          {activeTab === 'network' && (
            <div className="grid gap-2 animate-in fade-in zoom-in-95 duration-200">
              <Label>Stream URL</Label>
              <Input
                value={networkUrl}
                onChange={e => setNetworkUrl(e.target.value)}
                placeholder="rtsp://camera.stadium.local/match1"
                disabled={isWorking}
                autoFocus
              />
              <span className="text-xs text-zinc-500">
                Supported protocols: RTSP, RTMP, HTTP (HLS), SRT
              </span>
            </div>
          )}

          {/* Device Input */}
          {activeTab === 'device' && (
            <div className="grid gap-2 animate-in fade-in zoom-in-95 duration-200">
              <div className="flex justify-between items-center">
                <Label>Capture Device</Label>
                <Button 
                  variant="ghost" 
                  size="sm" 
                  className="h-6 px-2 text-xs"
                  onClick={discoverDevices}
                  disabled={isDiscovering || isWorking}
                >
                  {isDiscovering ? 'Scanning...' : 'Refresh'}
                </Button>
              </div>
              
              <select
                className="flex h-10 w-full items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                value={selectedDeviceId || ''}
                onChange={e => setSelectedDeviceId(e.target.value)}
                disabled={isWorking || devices.length === 0}
              >
                {devices.length === 0 && (
                  <option value="" disabled>No devices found</option>
                )}
                {devices.map(d => (
                  <option key={d.id} value={d.id}>
                    {d.name.length > 50 ? d.name.substring(0, 50) + '...' : d.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Error Message */}
          {error && (
            <div className="p-3 mt-2 rounded-lg bg-red-500/10 border border-red-500/20">
              <p className="text-sm text-red-500 font-medium">Error starting capture</p>
              <p className="text-xs text-red-400 mt-1">{error}</p>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => setNewLiveProjectDialogOpen(false)}
            disabled={isWorking}
          >
            Cancel
          </Button>
          <Button onClick={handleCreateAndStart} disabled={!isValid || isWorking}>
            {isWorking ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Starting Capture...
              </>
            ) : (
              'Start Capture & Create Project'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
