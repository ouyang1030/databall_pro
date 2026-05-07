import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useUIStore } from '@/store/ui-store'
import {
  Info,
  RefreshCw,
  Download,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react'
import { check, type Update } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { logger } from '@/lib/logger'

type UpdateState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'available'; version: string; body: string | null | undefined }
  | { status: 'downloading'; percent: number }
  | { status: 'ready' }
  | { status: 'up-to-date' }
  | { status: 'error'; message: string }

export function AboutDialog() {
  const aboutOpen = useUIStore(state => state.aboutOpen)
  const setAboutOpen = useUIStore(state => state.setAboutOpen)
  const pendingUpdateCheck = useUIStore(state => state.pendingUpdateCheck)
  const setPendingUpdateCheck = useUIStore(state => state.setPendingUpdateCheck)
  const [updateState, setUpdateState] = useState<UpdateState>({
    status: 'idle',
  })
  // Cache the Update object across check → download so we don't double-fetch latest.json.
  const pendingUpdateRef = useRef<Update | null>(null)

  const version =
    typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.0'

  // useCallback retained: referenced by the auto-run effect's deps array
  // below. React Compiler memoises function values, but eslint's
  // exhaustive-deps rule isn't compiler-aware — without the explicit
  // useCallback, lint reports a (false-positive) "function changes every
  // render" warning that breaks the `--max-warnings 0` CI gate.
  const handleCheckUpdates = useCallback(async () => {
    setUpdateState({ status: 'checking' })
    pendingUpdateRef.current = null
    try {
      const update = await check()
      if (update) {
        pendingUpdateRef.current = update
        setUpdateState({
          status: 'available',
          version: update.version,
          body: update.body,
        })
      } else {
        setUpdateState({ status: 'up-to-date' })
      }
    } catch (e) {
      logger.error('Update check failed', { error: e })
      setUpdateState({
        status: 'error',
        message: e instanceof Error ? e.message : String(e),
      })
    }
  }, [])

  // Reset on close — render-phase prevState pattern (recommended over an
  // effect that calls setState; see
  // https://react.dev/reference/react/useState#storing-information-from-previous-renders).
  const [prevAboutOpen, setPrevAboutOpen] = useState(aboutOpen)
  if (prevAboutOpen !== aboutOpen) {
    setPrevAboutOpen(aboutOpen)
    if (!aboutOpen) {
      setUpdateState({ status: 'idle' })
    }
  }

  // Ref-only cleanup on close — refs may not be mutated during render.
  useEffect(() => {
    if (!aboutOpen) {
      pendingUpdateRef.current = null
    }
  }, [aboutOpen])

  // Auto-run the update check when the menu (or anything else) flips
  // `pendingUpdateCheck` to true while the dialog is open. We need an effect
  // here — `handleCheckUpdates` reads the pending-update ref, which can't
  // happen during render — even though setState fires inside.
  useEffect(() => {
    if (aboutOpen && pendingUpdateCheck) {
      setPendingUpdateCheck(false)
      // eslint-disable-next-line react-hooks/set-state-in-effect
      handleCheckUpdates()
    }
  }, [aboutOpen, pendingUpdateCheck, setPendingUpdateCheck, handleCheckUpdates])

  const handleDownloadInstall = async () => {
    if (updateState.status !== 'available') return
    const update = pendingUpdateRef.current
    if (!update) {
      setUpdateState({
        status: 'error',
        message: 'Update reference was lost. Please check again.',
      })
      return
    }
    try {
      setUpdateState({ status: 'downloading', percent: 0 })
      let downloaded = 0
      let total = 0
      await update.downloadAndInstall(event => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength
          const percent = total > 0 ? Math.round((downloaded / total) * 100) : 0
          setUpdateState({ status: 'downloading', percent })
        } else if (event.event === 'Finished') {
          setUpdateState({ status: 'ready' })
        }
      })
    } catch (e) {
      logger.error('Update download/install failed', { error: e })
      setUpdateState({
        status: 'error',
        message: e instanceof Error ? e.message : String(e),
      })
    }
  }

  const handleRelaunch = async () => {
    try {
      await relaunch()
    } catch (e) {
      logger.error('Relaunch failed', { error: e })
      setUpdateState({
        status: 'error',
        message: e instanceof Error ? e.message : String(e),
      })
    }
  }

  const renderUpdateSection = () => {
    switch (updateState.status) {
      case 'idle':
        return (
          <Button
            variant="outline"
            size="sm"
            className="gap-2 text-xs"
            onClick={handleCheckUpdates}
          >
            <RefreshCw className="h-3 w-3" />
            Check for Updates
          </Button>
        )
      case 'checking':
        return (
          <Button
            variant="outline"
            size="sm"
            className="gap-2 text-xs"
            disabled
          >
            <RefreshCw className="h-3 w-3 animate-spin" />
            Checking...
          </Button>
        )
      case 'up-to-date':
        return (
          <div className="flex items-center gap-2 text-xs text-emerald-500">
            <CheckCircle2 className="h-3 w-3" />
            Already up to date
          </div>
        )
      case 'available':
        return (
          <div className="flex flex-col items-center gap-2 w-full">
            <div className="text-xs text-amber-400 font-medium">
              Update available: v{updateState.version}
            </div>
            {updateState.body && (
              <div className="w-full max-h-28 overflow-y-auto rounded border border-zinc-800 bg-zinc-900/60 p-2 text-left text-[11px] leading-relaxed text-zinc-300 whitespace-pre-wrap">
                {updateState.body}
              </div>
            )}
            <Button
              size="sm"
              className="gap-2 text-xs"
              onClick={handleDownloadInstall}
            >
              <Download className="h-3 w-3" />
              Download &amp; Install
            </Button>
          </div>
        )
      case 'downloading':
        return (
          <div className="flex flex-col items-center gap-2 w-full max-w-[180px]">
            <div className="text-xs text-zinc-400">
              Downloading... {updateState.percent}%
            </div>
            <div className="w-full h-1.5 bg-zinc-700 rounded-full overflow-hidden">
              <div
                className="h-full bg-primary transition-all duration-300"
                style={{ width: `${updateState.percent}%` }}
              />
            </div>
          </div>
        )
      case 'ready':
        return (
          <div className="flex flex-col items-center gap-2">
            <div className="text-xs text-emerald-400">
              Update downloaded! Restart to apply.
            </div>
            <Button
              size="sm"
              className="gap-2 text-xs"
              onClick={handleRelaunch}
            >
              Restart Now
            </Button>
          </div>
        )
      case 'error':
        return (
          <div className="flex flex-col items-center gap-2 w-full">
            <div className="flex items-center gap-2 text-xs text-red-400">
              <AlertCircle className="h-3 w-3 shrink-0" />
              <span>Update failed</span>
            </div>
            <div
              className="w-full max-w-[260px] max-h-20 overflow-y-auto rounded border border-red-900/40 bg-red-950/30 p-2 text-left text-[11px] leading-relaxed text-red-300 whitespace-pre-wrap break-words"
              title={updateState.message}
            >
              {updateState.message}
            </div>
            <Button
              variant="outline"
              size="sm"
              className="gap-2 text-xs"
              onClick={handleCheckUpdates}
            >
              <RefreshCw className="h-3 w-3" />
              Retry
            </Button>
          </div>
        )
    }
  }

  return (
    <Dialog open={aboutOpen} onOpenChange={setAboutOpen}>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle className="flex flex-col items-center gap-2 pt-6 pb-2">
            <div className="rounded-full bg-primary/10 p-4">
              <Info className="h-8 w-8 text-primary" />
            </div>
            <div className="text-2xl font-bold tracking-tight">Databallpro</div>
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-4 text-center pb-6">
          <p className="text-sm text-zinc-400 leading-relaxed">
            Integrating Video Annotation and Tracking Data
            <br />
            for Sport Science
          </p>

          <div className="mx-auto h-px w-full max-w-[200px] bg-border my-2" />

          <div className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs text-zinc-500 text-left px-8">
            <span className="font-semibold">Version:</span>
            <span>{version}</span>
            <span className="font-semibold">Context/UI:</span>
            <span>React 19.x, Tailwind v4</span>
            <span className="font-semibold">Tauri:</span>
            <span>2.x</span>
            <span className="font-semibold">Runtime/Engine:</span>
            <span>
              {window.navigator.userAgent.includes('Mac')
                ? 'WebKit (macOS)'
                : 'WebView'}
            </span>
            <span className="font-semibold">OS:</span>
            <span>
              {navigator.userAgent.includes('Mac')
                ? 'Darwin'
                : navigator.userAgent.includes('Win')
                  ? 'Windows'
                  : 'Linux'}{' '}
              {navigator.platform.includes('Intel') ||
              navigator.userAgent.includes('Intel')
                ? 'x86_64'
                : 'arm64'}
            </span>
          </div>

          <div className="mx-auto h-px w-full max-w-[200px] bg-border my-1" />

          <div className="flex flex-col items-center gap-2">
            {renderUpdateSection()}
          </div>

          <div className="mt-2 text-xs text-zinc-500 leading-relaxed">
            <p>
              &copy; {new Date().getFullYear()} Data Analytics in Sports ·
              University of Vienna.
              <br />
              All rights reserved.
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
