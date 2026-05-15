import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import Hls from 'hls.js'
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
import { useLiveStore } from '@/store/live-store'
import { useCreateProject } from '../hooks/useCreateProject'
import { ProjectLocationField } from './ProjectLocationField'
import { getPlatform } from '@/hooks/use-platform'
import { commands } from '@/lib/tauri-bindings'
import type { CameraDevice, CaptureSource } from '@/lib/bindings'
import { mkdir } from '@tauri-apps/plugin-fs'
import { logger } from '@/lib/logger'

type SourceTab = 'network' | 'device'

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
        {loading && <Loader2 className="h-3 w-3 animate-spin text-zinc-400" />}
      </div>

      {enabled && (
        <div className="rounded-md overflow-hidden border border-zinc-800 bg-black aspect-video relative">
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
        <p className="text-[11px] text-zinc-500 leading-relaxed text-center">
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
  const [devices, setDevices] = useState<CameraDevice[]>([])
  const [selectedDeviceId, setSelectedDeviceId] = useState<string | null>(null)
  const [isDiscovering, setIsDiscovering] = useState(false)
  const [isStartingCapture, setIsStartingCapture] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Preview state — shared between camera (WebRTC) and network (hls.js +
  // backend FFmpeg) flows. Only one path is active at a time, gated by
  // the current tab. Streams / hls instances live in refs so render
  // cycles don't churn them.
  const [previewEnabled, setPreviewEnabled] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [isPreviewLoading, setIsPreviewLoading] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const previewStreamRef = useRef<MediaStream | null>(null)
  const hlsRef = useRef<Hls | null>(null)
  // Tracks whether a backend preview FFmpeg is running so we know to
  // call stopNetworkPreview on teardown — avoids hitting the backend on
  // every dialog close when no preview was ever started.
  const networkPreviewActiveRef = useRef(false)

  // Tracks whether we've already enumerated devices for this dialog
  // session. Discovery spawns an ffmpeg subprocess (slow on macOS
  // because avfoundation init is a couple hundred ms), so we don't
  // want to re-run it every time the user toggles tabs back to
  // "device". The "Refresh" button (`discoverDevices()` direct call)
  // bypasses this and forces a re-scan.
  const hasDiscoveredRef = useRef(false)

  // useCallback retained: referenced by the tab-change effect's deps below.
  // Functional setSelectedDeviceId reads the latest selection without
  // forcing selectedDeviceId into this function's deps.
  const discoverDevices = useCallback(async () => {
    setIsDiscovering(true)
    setError(null)
    try {
      const result = await commands.discoverLocalCameras()
      if (result.status === 'ok') {
        setDevices(result.data)
        if (result.data.length > 0) {
          setSelectedDeviceId(prev => prev ?? result.data[0]?.id ?? null)
        } else {
          setError(
            'No video capture devices found. Please connect a camera or capture card.'
          )
        }
        hasDiscoveredRef.current = true
      } else {
        setError(result.error.message)
      }
    } catch (e) {
      setError(`Device discovery failed: ${e}`)
    } finally {
      setIsDiscovering(false)
    }
  }, [])

  // Discover devices the first time the user lands on the device tab in
  // this dialog session. Subsequent tab switches reuse the cached list.
  useEffect(() => {
    if (
      activeTab === 'device' &&
      newLiveProjectDialogOpen &&
      !hasDiscoveredRef.current
    ) {
      discoverDevices()
    }
  }, [activeTab, newLiveProjectDialogOpen, discoverDevices])

  // Reset state when dialog closes/opens
  useEffect(() => {
    if (newLiveProjectDialogOpen) {
      setName('')
      setBaseDir('')
      setNetworkUrl('')
      setError(null)
      setIsStartingCapture(false)
      setPreviewEnabled(false)
      setPreviewError(null)
      // Force a fresh device scan on each dialog open — the user may
      // have plugged in or removed a camera between sessions.
      hasDiscoveredRef.current = false
    }
  }, [newLiveProjectDialogOpen])

  // Drop any preview that's still alive — covers both the WebRTC camera
  // path and the hls.js + backend FFmpeg network path. Calling this on
  // every effect cleanup means consumers don't have to think about
  // which preview type is currently active.
  const stopPreviewStream = useCallback(() => {
    // Camera path: stop tracks first so the camera light goes off.
    const stream = previewStreamRef.current
    if (stream) {
      stream.getTracks().forEach(t => t.stop())
      previewStreamRef.current = null
    }
    // Network path: tear down hls.js, then ask backend to kill FFmpeg.
    if (hlsRef.current) {
      hlsRef.current.destroy()
      hlsRef.current = null
    }
    if (networkPreviewActiveRef.current) {
      networkPreviewActiveRef.current = false
      // Fire-and-forget — the backend force_stop is idempotent.
      commands.stopNetworkPreview().catch(e => {
        logger.warn('stopNetworkPreview threw', { error: e })
      })
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null
      videoRef.current.removeAttribute('src')
      videoRef.current.load()
    }
  }, [])

  // Switching tabs cancels any in-flight preview — a network URL and a
  // camera device are different commitments, so don't auto-resume.
  useEffect(() => {
    setPreviewEnabled(false)
    setPreviewError(null)
    stopPreviewStream()
  }, [activeTab, stopPreviewStream])

  // Tear down preview when the dialog closes — otherwise the OS keeps
  // the camera light on after the user cancels.
  useEffect(() => {
    if (!newLiveProjectDialogOpen) {
      stopPreviewStream()
      setPreviewEnabled(false)
      setPreviewError(null)
    }
  }, [newLiveProjectDialogOpen, stopPreviewStream])

  // Drive the preview stream lifecycle. Re-runs whenever the toggle,
  // selected device, or tab changes. Matches our backend device list to
  // a WebRTC deviceId by label — they're separate ID spaces (FFmpeg
  // index vs. WebRTC crypto hash) but the displayed name is the same.
  useEffect(() => {
    if (
      !previewEnabled ||
      activeTab !== 'device' ||
      !selectedDeviceId ||
      !newLiveProjectDialogOpen
    ) {
      stopPreviewStream()
      setPreviewError(null)
      return
    }

    let cancelled = false

    const start = async () => {
      setIsPreviewLoading(true)
      setPreviewError(null)
      // Replace any existing stream first — switching cameras must
      // release the previous one before requesting the new one.
      stopPreviewStream()

      const target = devices.find(d => d.id === selectedDeviceId)
      const targetName = target?.name ?? ''

      try {
        // Guard: navigator.mediaDevices requires a secure context
        // (HTTPS or localhost). In Tauri production builds using the
        // tauri:// custom protocol it may be undefined.
        if (!navigator.mediaDevices) {
          setPreviewError(
            'Camera preview is unavailable — the browser context does not support media devices. Please rebuild the app with HTTP scheme enabled.'
          )
          logger.warn(
            'navigator.mediaDevices is undefined — not a secure context'
          )
          return
        }

        // Permission must be granted before enumerateDevices() returns
        // labels. Open a throwaway stream first if we can't see labels
        // yet — getUserMedia triggers the macOS permission prompt.
        let webrtcDevices = await navigator.mediaDevices.enumerateDevices()
        const noLabels = webrtcDevices.every(d => !d.label)
        if (noLabels) {
          const probe = await navigator.mediaDevices.getUserMedia({
            video: true,
          })
          probe.getTracks().forEach(t => t.stop())
          webrtcDevices = await navigator.mediaDevices.enumerateDevices()
        }

        const match = webrtcDevices.find(
          d =>
            d.kind === 'videoinput' &&
            d.label &&
            (d.label === targetName ||
              d.label.includes(targetName) ||
              targetName.includes(d.label))
        )

        const stream = await navigator.mediaDevices.getUserMedia({
          video: match?.deviceId
            ? { deviceId: { exact: match.deviceId } }
            : true,
        })

        if (cancelled) {
          stream.getTracks().forEach(t => t.stop())
          return
        }

        previewStreamRef.current = stream
        if (videoRef.current) {
          videoRef.current.srcObject = stream
        }

        if (!match) {
          logger.warn(
            'Preview started on default camera — no WebRTC label match',
            { targetName }
          )
        }
      } catch (e: unknown) {
        if (cancelled) return
        const err = e as { name?: string; message?: string }
        if (
          err.name === 'NotAllowedError' ||
          err.name === 'PermissionDeniedError'
        ) {
          setPreviewError(
            'Camera permission denied. Open System Settings → Privacy & Security → Camera and enable this app, then toggle Preview again.'
          )
        } else if (err.name === 'NotFoundError') {
          setPreviewError(
            'Camera not found by the WebView. Try unplugging and reconnecting it, or pick a different device.'
          )
        } else {
          setPreviewError(
            `Preview failed: ${err.message ?? err.name ?? 'unknown error'}`
          )
        }
        logger.warn('Preview failed', { error: e })
      } finally {
        if (!cancelled) setIsPreviewLoading(false)
      }
    }

    start()

    return () => {
      cancelled = true
      stopPreviewStream()
    }
  }, [
    previewEnabled,
    activeTab,
    selectedDeviceId,
    newLiveProjectDialogOpen,
    devices,
    stopPreviewStream,
  ])

  // Network preview — start a backend FFmpeg → HLS pipeline and pipe
  // the playlist into hls.js. Mirrors the camera-preview effect shape
  // but routes through Tauri instead of WebRTC. Re-runs when the URL
  // changes so the user can edit the URL with preview on and see the
  // result reload. The 600 ms debounce stops us from spawning a fresh
  // FFmpeg child on every keystroke while the user is still typing.
  useEffect(() => {
    if (
      !previewEnabled ||
      activeTab !== 'network' ||
      !networkUrl.trim() ||
      !newLiveProjectDialogOpen
    ) {
      stopPreviewStream()
      setPreviewError(null)
      return
    }

    let cancelled = false

    const start = async () => {
      if (cancelled) return
      setIsPreviewLoading(true)
      setPreviewError(null)
      stopPreviewStream()

      try {
        const result = await commands.startNetworkPreview(networkUrl.trim())
        if (cancelled) {
          // Effect re-ran or unmounted before FFmpeg finished spinning
          // up. The backend already produced a playlist by the time it
          // returned `ok`, so we must explicitly stop it.
          commands.stopNetworkPreview().catch(stopErr => {
            logger.warn('stopNetworkPreview after cancel threw', {
              error: stopErr,
            })
          })
          return
        }
        if (result.status !== 'ok') {
          throw new Error(result.error.message)
        }
        networkPreviewActiveRef.current = true

        const hls = new Hls({
          // Low-latency tuning: the preview is meant to feel live, and
          // hls.js's default settings target VOD-style buffering.
          lowLatencyMode: true,
          backBufferLength: 4,
          liveSyncDuration: 2,
          liveMaxLatencyDuration: 6,
        })
        hlsRef.current = hls

        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data.fatal) return
          logger.warn('hls.js preview fatal error', {
            type: data.type,
            details: data.details,
          })
          setPreviewError(
            `Preview playback failed: ${data.details ?? 'unknown error'}`
          )
        })

        hls.loadSource(result.data.hlsUrl)
        if (videoRef.current) {
          hls.attachMedia(videoRef.current)
          videoRef.current.play().catch(() => {
            // Autoplay can be blocked until the user gestures; muted
            // inline playback should bypass it but we silently swallow
            // the rejection rather than surfacing a non-actionable error.
          })
        }
      } catch (e: unknown) {
        if (cancelled) return
        const msg = e instanceof Error ? e.message : String(e)
        setPreviewError(`Preview failed: ${msg}`)
        logger.warn('Network preview failed', { error: e })
      } finally {
        if (!cancelled) setIsPreviewLoading(false)
      }
    }

    const timer = setTimeout(start, 600)

    return () => {
      cancelled = true
      clearTimeout(timer)
      stopPreviewStream()
    }
  }, [
    previewEnabled,
    activeTab,
    networkUrl,
    newLiveProjectDialogOpen,
    stopPreviewStream,
  ])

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

    // Release the preview stream BEFORE handing the camera off to
    // FFmpeg. AVFoundation will return "Device or resource busy" if
    // WebRTC is still holding the device when FFmpeg tries to open it.
    stopPreviewStream()
    setPreviewEnabled(false)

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
    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-')
      .slice(0, 19)
    const outputPath = `${projectDir}${separator}live_${timestamp}.mp4`

    // Tracks whether FFmpeg is already running. If a later step (createProject)
    // fails, we must tell the backend to stop — otherwise the camera keeps
    // recording with no UI to control it.
    let captureStarted = false

    try {
      // 1. Create the project directory if it doesn't exist
      try {
        await mkdir(projectDir, { recursive: true })
      } catch (e) {
        logger.warn('Mkdir failed, ignoring (might exist)', {
          dir: projectDir,
          err: e,
        })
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
      useLiveStore
        .getState()
        .setSession(session.hls_url, session.recording_path)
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

  const isValid =
    name.trim() &&
    projectDir &&
    (activeTab === 'network' ? networkUrl.trim() : selectedDeviceId)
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
              placeholder="e.g. World Cup Final 2026"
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
          <div className="flex gap-2 p-1 bg-zinc-900 rounded-lg border border-zinc-800">
            <Button
              variant={activeTab === 'network' ? 'secondary' : 'ghost'}
              className="flex-1 h-8 text-sm"
              onClick={() => setActiveTab('network')}
              disabled={isWorking}
            >
              🌐 {t('newLiveProject.tabs.network')}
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

          {/* Network Input */}
          {activeTab === 'network' && (
            <div className="grid gap-2 animate-in fade-in zoom-in-95 duration-200">
              <Label>{t('newLiveProject.streamUrl')}</Label>
              <Input
                value={networkUrl}
                onChange={e => setNetworkUrl(e.target.value)}
                placeholder="rtsp://camera.stadium.local/match1"
                disabled={isWorking}
                autoFocus
              />
              <span className="text-xs text-zinc-500">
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
                  onClick={discoverDevices}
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

          {/* Error Message */}
          {error && (
            <div className="p-3 mt-2 rounded-lg bg-red-500/10 border border-red-500/20">
              <p className="text-sm text-red-500 font-medium">
                {t('newLiveProject.errorStarting')}
              </p>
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
