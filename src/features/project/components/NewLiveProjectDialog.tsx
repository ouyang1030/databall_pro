import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import { listen } from '@tauri-apps/api/event'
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
import { Switch } from '@/components/ui/switch'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useLiveStore } from '@/shared/stores/liveStore'
import { useCreateProject } from '../hooks/useCreateProject'
import { ProjectLocationField } from './ProjectLocationField'
import { getPlatform } from '@/hooks/use-platform'
import { commands } from '@/lib/tauri-bindings'
import type { CaptureSource } from '@/lib/bindings'
import { WEB_PLAYER_STREAM_DETECTED_EVENT } from '@/lib/events'
import { useDeviceDiscovery } from '../hooks/useDeviceDiscovery'
import { useLivePreview } from '../hooks/useLivePreview'
import { mkdir } from '@tauri-apps/plugin-fs'
import { logger } from '@/lib/logger'

type SourceTab = 'web' | 'network' | 'device'

/** Shared preview toggle + video feed + hint text used by both network and device tabs. */
function PreviewSection({
  switchId,
  enabled,
  onToggle,
  disabled,
  loading,
  error,
  videoRef,
  hintKey,
}: {
  switchId: string
  enabled: boolean
  onToggle: (v: boolean) => void
  disabled: boolean
  loading: boolean
  error: string | null
  videoRef: React.RefObject<HTMLVideoElement | null>
  hintKey: string
}) {
  const { t } = useTranslation()
  return (
    <>
      <div className="flex items-center gap-2 pt-1">
        <Switch
          id={switchId}
          checked={enabled}
          onCheckedChange={onToggle}
          disabled={disabled}
        />
        <Label
          htmlFor={switchId}
          className="text-sm font-medium cursor-pointer"
        >
          {t('newLiveProject.preview')}
        </Label>
        {loading && (
          <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />
        )}
      </div>

      {enabled && (
        <div className="rounded-md overflow-hidden border border-border bg-black aspect-video relative">
          {error ? (
            <div className="absolute inset-0 flex items-center justify-center p-3 text-xs text-amber-300 text-center">
              {error}
            </div>
          ) : (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-contain"
            />
          )}
        </div>
      )}

      {enabled && !error && (
        <p className="text-[11px] text-foreground-subtle leading-relaxed text-center">
          {t(hintKey)}
        </p>
      )}
    </>
  )
}

export function NewLiveProjectDialog() {
  const { t } = useTranslation()
  const newLiveProjectDialogOpen = useProjectStore(
    state => state.newLiveProjectDialogOpen
  )
  const setNewLiveProjectDialogOpen = useProjectStore(
    state => state.setNewLiveProjectDialogOpen
  )
  const { isCreating, selectProjectDir, createProject } = useCreateProject()

  // Project Fields
  const [name, setName] = useState('')
  const [baseDir, setBaseDir] = useState('')

  const separator = getPlatform() === 'windows' ? '\\' : '/'
  // Recompute the actual project dir whenever name or baseDir changes
  const projectDir =
    baseDir && name.trim() ? `${baseDir}${separator}${name.trim()}` : baseDir

  // Live Fields
  const [activeTab, setActiveTab] = useState<SourceTab>('network')
  const [networkUrl, setNetworkUrl] = useState('')
  // Web Player flow: user types the page URL and clicks Open Browser; the
  // helper window's injected hook posts back the manifest URL + request
  // headers, which we land in `resolvedStream`. With a non-null
  // `resolvedStream` the Start button enables and the eventual capture
  // call goes through as a regular NetworkStream — see the build-source
  // branch below.
  const [pageUrl, setPageUrl] = useState('')
  const [resolvedStream, setResolvedStream] = useState<{
    url: string
    headers: Record<string, string>
  } | null>(null)
  const [isOpeningBrowser, setIsOpeningBrowser] = useState(false)
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null)
  const [isStartingCapture, setIsStartingCapture] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [previewEnabled, setPreviewEnabled] = useState(false)

  // Bumped each time the dialog opens to force a fresh device scan —
  // the user may have plugged in or removed a camera since last time.
  const [scanGeneration, setScanGeneration] = useState(0)

  const {
    devices,
    isDiscovering,
    error: discoveryError,
    refresh: refreshDevices,
  } = useDeviceDiscovery({
    enabled: activeTab === 'device' && newLiveProjectDialogOpen,
    scanGeneration,
  })

  // Auto-select the first device once discovery resolves, but only if
  // nothing has been picked yet (so user choice survives a refresh).
  useEffect(() => {
    if (devices.length > 0 && selectedDeviceId === null) {
      setSelectedDeviceId(devices[0]?.id ?? null)
    }
  }, [devices, selectedDeviceId])

  const {
    videoRef,
    isLoading: isPreviewLoading,
    error: previewError,
    stop: stopPreview,
  } = useLivePreview({
    enabled: previewEnabled,
    dialogOpen: newLiveProjectDialogOpen,
    source: {
      tab: activeTab,
      deviceId: selectedDeviceId,
      devices,
      networkUrl,
    },
  })

  // Reset state when dialog closes/opens.
  useEffect(() => {
    if (newLiveProjectDialogOpen) {
      setName('')
      setBaseDir('')
      setNetworkUrl('')
      setPageUrl('')
      setResolvedStream(null)
      setError(null)
      setIsStartingCapture(false)
      setPreviewEnabled(false)
      // Trigger a fresh device scan — see scanGeneration comment.
      setScanGeneration(g => g + 1)
    } else {
      // Dialog closed — close the helper browser too. Without this,
      // canceling the dialog leaves the user staring at a dangling
      // Web Player window with no obvious dialog to bring back.
      void commands.closeWebPlayer()
    }
  }, [newLiveProjectDialogOpen])

  // Listen for the helper browser's stream-detection events. Mounting once
  // and switching behaviour on `newLiveProjectDialogOpen` would be cleaner,
  // but the dialog mounts/unmounts on close so a single global listener
  // would leak across re-opens.
  useEffect(() => {
    if (!newLiveProjectDialogOpen) return
    const unlistenPromise = listen<{
      url: string
      headers: Record<string, string>
    }>(WEB_PLAYER_STREAM_DETECTED_EVENT, event => {
      setResolvedStream(event.payload)
      setError(null)
    })
    return () => {
      void unlistenPromise.then(unlisten => unlisten())
    }
  }, [newLiveProjectDialogOpen])

  // Switching tabs drops the preview commitment — a network URL and a
  // camera device are different intents, don't carry one to the other.
  useEffect(() => {
    setPreviewEnabled(false)
  }, [activeTab])

  const handleSelectProjectDir = async () => {
    const path = await selectProjectDir()
    if (path) {
      setBaseDir(path)
    }
  }

  const handleOpenWebPlayer = async () => {
    const trimmed = pageUrl.trim()
    if (!trimmed) return
    setIsOpeningBrowser(true)
    setError(null)
    try {
      const result = await commands.openWebPlayer(trimmed)
      if (result.status !== 'ok') {
        throw new Error(result.error.message)
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg)
    } finally {
      setIsOpeningBrowser(false)
    }
  }

  const handleClearResolvedStream = () => {
    setResolvedStream(null)
    void commands.closeWebPlayer()
  }

  const handleCreateAndStart = async () => {
    if (!name.trim() || !projectDir) return

    setIsStartingCapture(true)
    setError(null)

    // Release the preview stream BEFORE handing the camera off to
    // FFmpeg. AVFoundation will return "Device or resource busy" if
    // WebRTC is still holding the device when FFmpeg tries to open it.
    stopPreview()
    setPreviewEnabled(false)

    // Build source
    let source: CaptureSource
    if (activeTab === 'web') {
      // Web Player resolves to a regular NetworkStream — the helper
      // browser already handed us the manifest URL + request headers.
      // Validation upstream keeps us out of this branch when
      // resolvedStream is still null.
      if (!resolvedStream) {
        setError(t('newLiveProject.webPlayer.noResolvedStream'))
        setIsStartingCapture(false)
        return
      }
      source = {
        type: 'NetworkStream',
        url: resolvedStream.url,
        headers: resolvedStream.headers,
      }
    } else if (activeTab === 'network') {
      if (!networkUrl.trim()) {
        setError(t('newLiveProject.error.needStreamUrl'))
        setIsStartingCapture(false)
        return
      }
      source = { type: 'NetworkStream', url: networkUrl.trim(), headers: null }
    } else {
      if (!selectedDeviceId) {
        setError(t('newLiveProject.error.needDevice'))
        setIsStartingCapture(false)
        return
      }
      source = { type: 'LocalDevice', device_id: selectedDeviceId }
    }

    // Determine output path inside project dir
    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-')
      .slice(0, 19)
    const outputPath = `${projectDir}${separator}live_${timestamp}.mp4`

    // Tracks whether FFmpeg is already running. If a later step (createProject)
    // fails, we must tell the backend to stop — otherwise the camera keeps
    // recording with no UI to control it.
    let captureStarted = false
    const rollBackCapture = async () => {
      if (captureStarted) {
        try {
          await commands.stopLiveCapture()
        } catch (stopErr) {
          logger.warn('Failed to stop capture after error', { error: stopErr })
        }
      }
      useLiveStore.getState().reset()
    }

    try {
      // 1. Create the project directory if it doesn't exist
      await mkdir(projectDir, { recursive: true })

      // 2. Start Live Capture natively
      useLiveStore.getState().setStatus('starting')
      const captureResult = await commands.startLiveCapture(source, outputPath)

      if (captureResult.status !== 'ok') {
        throw new Error(captureResult.error.message)
      }
      captureStarted = true

      // Hook up HLS stream via LiveStore
      const session = captureResult.data
      useLiveStore
        .getState()
        .setSession(session.hls_url, session.recording_path)
      // Persist source + dir so auto-reconnect can restart capture if FFmpeg crashes
      useLiveStore.getState().setReconnectParams(source, projectDir)

      // 3. Create the Database/Project using the expected new video file
      // Now that the file is touched by Rust beforehand, creating the project initializes it safely.
      const project = await createProject(
        {
          name: name.trim(),
          videoPath: outputPath,
          schemePath: null,
          projectDir,
        },
        { keepLiveCapture: true }
      )

      if (!project) {
        // createProject reports a failure itself and returns null rather
        // than throwing; the capture it was to record has no project now.
        await rollBackCapture()
        return
      }
      setNewLiveProjectDialogOpen(false)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(t('newLiveProject.error.startFailed', { message: msg }))
      await rollBackCapture()
    } finally {
      setIsStartingCapture(false)
    }
  }

  // Each tab gates the source half of the form against its own input.
  // Web Player needs the helper browser to have come back with a manifest;
  // the other two need URL / device-id respectively.
  const sourceReady =
    activeTab === 'web'
      ? resolvedStream !== null
      : activeTab === 'network'
        ? Boolean(networkUrl.trim())
        : Boolean(selectedDeviceId)
  const isValid = Boolean(name.trim() && projectDir && sourceReady)
  const isWorking = isCreating || isStartingCapture

  return (
    <Dialog
      open={newLiveProjectDialogOpen}
      onOpenChange={setNewLiveProjectDialogOpen}
    >
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle>{t('newLiveProject.title')}</DialogTitle>
          <DialogDescription>
            {t('newLiveProject.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 py-4">
          {/* Project Name */}
          <div className="grid gap-2">
            <Label htmlFor="live-name">{t('newProject.projectName')}</Label>
            <Input
              id="live-name"
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder={t('newLiveProject.placeholder.name')}
              disabled={isWorking}
            />
          </div>

          <ProjectLocationField
            id="live-location"
            value={projectDir}
            onPick={handleSelectProjectDir}
            disabled={isWorking}
          />

          {/* Live Capture Tabs */}
          <div className="flex gap-2 p-1 bg-panel rounded-lg border border-border">
            <Button
              variant={activeTab === 'web' ? 'secondary' : 'ghost'}
              className="flex-1 h-8 text-sm"
              onClick={() => setActiveTab('web')}
              disabled={isWorking}
            >
              🌐 {t('newLiveProject.tabs.web')}
            </Button>
            <Button
              variant={activeTab === 'network' ? 'secondary' : 'ghost'}
              className="flex-1 h-8 text-sm"
              onClick={() => setActiveTab('network')}
              disabled={isWorking}
            >
              🔗 {t('newLiveProject.tabs.network')}
            </Button>
            <Button
              variant={activeTab === 'device' ? 'secondary' : 'ghost'}
              className="flex-1 h-8 text-sm"
              onClick={() => setActiveTab('device')}
              disabled={isWorking}
            >
              📹 {t('newLiveProject.tabs.device')}
            </Button>
          </div>

          {/* Web Player tab. Two render states:
              1) `resolvedStream === null` — show the page URL input + Open
                 Browser button. The helper window's injected hook will
                 eventually fire `web-player-stream-detected`, populating
                 `resolvedStream` and flipping us into state 2.
              2) `resolvedStream` set — show the captured manifest URL +
                 Clear (drop + close helper) / Re-open buttons. */}
          {activeTab === 'web' && (
            <div className="grid gap-2 animate-in fade-in zoom-in-95 duration-200">
              {resolvedStream === null ? (
                <>
                  <Label htmlFor="live-page-url">
                    {t('newLiveProject.webPlayer.pageUrl')}
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      id="live-page-url"
                      value={pageUrl}
                      onChange={e => setPageUrl(e.target.value)}
                      placeholder={t('newLiveProject.placeholder.pageUrl')}
                      disabled={isWorking || isOpeningBrowser}
                      autoFocus
                    />
                    <Button
                      variant="secondary"
                      onClick={handleOpenWebPlayer}
                      disabled={
                        isWorking || isOpeningBrowser || !pageUrl.trim()
                      }
                    >
                      {isOpeningBrowser ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        t('newLiveProject.webPlayer.openBrowser')
                      )}
                    </Button>
                  </div>
                  <span className="text-xs text-foreground-subtle">
                    {t('newLiveProject.webPlayer.hint')}
                  </span>
                </>
              ) : (
                <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-emerald-300">
                      {t('newLiveProject.webPlayer.detected')}
                    </span>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-xs text-foreground"
                      onClick={handleClearResolvedStream}
                      disabled={isWorking}
                    >
                      {t('newLiveProject.webPlayer.clear')}
                    </Button>
                  </div>
                  <p className="mt-1 break-all font-mono text-[11px] text-emerald-200/90">
                    {resolvedStream.url}
                  </p>
                  {Object.keys(resolvedStream.headers).length > 0 && (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      {t('newLiveProject.webPlayer.headersAttached', {
                        count: Object.keys(resolvedStream.headers).length,
                      })}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Network Input */}
          {activeTab === 'network' && (
            <div className="grid gap-2 animate-in fade-in zoom-in-95 duration-200">
              <Label>{t('newLiveProject.streamUrl')}</Label>
              <Input
                value={networkUrl}
                onChange={e => setNetworkUrl(e.target.value)}
                placeholder={t('newLiveProject.placeholder.streamUrl')}
                disabled={isWorking}
                autoFocus
              />
              <span className="text-xs text-foreground-subtle">
                {t('newLiveProject.supportedProtocols')}
              </span>

              <PreviewSection
                switchId="network-preview"
                enabled={previewEnabled}
                onToggle={setPreviewEnabled}
                disabled={isWorking || !networkUrl.trim()}
                loading={isPreviewLoading}
                error={previewError}
                videoRef={videoRef}
                hintKey="newLiveProject.connectingHint"
              />
            </div>
          )}

          {/* Device Input */}
          {activeTab === 'device' && (
            <div className="grid gap-2 animate-in fade-in zoom-in-95 duration-200">
              <div className="flex justify-between items-center">
                <Label>{t('newLiveProject.captureDevice')}</Label>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-xs"
                  onClick={refreshDevices}
                  disabled={isDiscovering || isWorking}
                >
                  {isDiscovering
                    ? t('newLiveProject.scanning')
                    : t('newLiveProject.refresh')}
                </Button>
              </div>

              <select
                className="flex h-10 w-full items-center justify-between rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                value={selectedDeviceId || ''}
                onChange={e => setSelectedDeviceId(e.target.value)}
                disabled={isWorking || devices.length === 0}
              >
                {devices.length === 0 && (
                  <option value="" disabled>
                    {t('newLiveProject.noDevices')}
                  </option>
                )}
                {devices.map(d => (
                  <option key={d.id} value={d.id}>
                    {d.name.length > 50
                      ? d.name.substring(0, 50) + '...'
                      : d.name}
                  </option>
                ))}
              </select>

              <PreviewSection
                switchId="live-preview"
                enabled={previewEnabled}
                onToggle={setPreviewEnabled}
                disabled={isWorking || !selectedDeviceId}
                loading={isPreviewLoading}
                error={previewError}
                videoRef={videoRef}
                hintKey="newLiveProject.cameraPermission"
              />
            </div>
          )}

          {/* Error Message — capture-start failures take priority over
              device-discovery errors when both are present. */}
          {(error || discoveryError) && (
            <div className="p-3 mt-2 rounded-lg bg-red-500/10 border border-red-500/20">
              <p className="text-sm text-red-500 font-medium">
                {t('newLiveProject.errorStarting')}
              </p>
              <p className="text-xs text-red-400 mt-1">
                {error ?? discoveryError}
              </p>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => setNewLiveProjectDialogOpen(false)}
            disabled={isWorking}
          >
            {t('common.cancel')}
          </Button>
          <Button
            onClick={handleCreateAndStart}
            disabled={!isValid || isWorking}
          >
            {isWorking ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t('newLiveProject.startingCapture')}
              </>
            ) : (
              t('newLiveProject.startCreate')
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
