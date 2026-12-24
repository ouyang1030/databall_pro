import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useUIStore } from '@/shared/stores/uiStore'
import {
  Info,
  RefreshCw,
  Download,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react'
import { check, type Update } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { getPlatform } from '@/hooks/use-platform'
import { logger } from '@/lib/logger'
import { confirmLiveCaptureStopped } from '@/shared/stores/liveStore'

type UpdateState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'available'; version: string; body: string | null | undefined }
  | { status: 'downloading'; percent: number }
  | { status: 'ready' }
  | { status: 'up-to-date' }
  | { status: 'error'; message: string }

export function AboutDialog() {
  const { t } = useTranslation()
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
      await update.download(event => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength
          const percent = total > 0 ? Math.round((downloaded / total) * 100) : 0
          setUpdateState({ status: 'downloading', percent })
        }
      })
      // On Windows, installing ends the app at once. A live recording that is
      // not finished by then cannot be played.
      if (getPlatform() === 'windows' && !(await confirmLiveCaptureStopped())) {
        setUpdateState({ status: 'error', message: t('about.stopUnconfirmed') })
        return
      }
      await update.install()
      setUpdateState({ status: 'ready' })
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
            {t('about.checkForUpdates')}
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
            {t('about.checking')}
          </Button>
        )
      case 'up-to-date':
        return (
          <div className="flex items-center gap-2 text-xs text-emerald-500">
            <CheckCircle2 className="h-3 w-3" />
            {t('about.upToDate')}
          </div>
        )
      case 'available':
        return (
          <div className="flex flex-col items-center gap-2 w-full">
            <div className="text-xs text-amber-400 font-medium">
              {t('about.updateAvailable', { version: updateState.version })}
            </div>
            {updateState.body && (
              <div className="w-full max-h-28 overflow-y-auto rounded border border-border bg-panel/60 p-2 text-start text-[11px] leading-relaxed text-foreground whitespace-pre-wrap">
                {updateState.body}
              </div>
            )}
            <Button
              size="sm"
              className="gap-2 text-xs"
              onClick={handleDownloadInstall}
            >
              <Download className="h-3 w-3" />
              {t('about.downloadInstall')}
            </Button>
          </div>
        )
      case 'downloading':
        return (
          <div className="flex flex-col items-center gap-2 w-full max-w-[180px]">
            <div className="text-xs text-muted-foreground">
              {t('about.downloading', { percent: updateState.percent })}
            </div>
            <div className="w-full h-1.5 bg-panel-active rounded-full overflow-hidden">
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
              {t('about.downloaded')}
            </div>
            <Button
              size="sm"
              className="gap-2 text-xs"
              onClick={handleRelaunch}
            >
              {t('about.restartNow')}
            </Button>
          </div>
        )
      case 'error':
        return (
          <div className="flex flex-col items-center gap-2 w-full">
            <div className="flex items-center gap-2 text-xs text-red-400">
              <AlertCircle className="h-3 w-3 shrink-0" />
              <span>{t('about.updateFailed')}</span>
            </div>
            <div
              className="w-full max-w-[260px] max-h-20 overflow-y-auto rounded border border-red-900/40 bg-red-950/30 p-2 text-start text-[11px] leading-relaxed text-red-300 whitespace-pre-wrap break-words"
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
              {t('about.retry')}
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
            <div className="text-2xl font-bold tracking-tight">DataballPro</div>
          </DialogTitle>
        </DialogHeader>

        <div className="flex flex-col gap-4 text-center pb-6">
          <p className="text-sm text-muted-foreground leading-relaxed">
            {t('about.tagline')}
          </p>

          <div className="mx-auto h-px w-full max-w-[200px] bg-border my-2" />

          <div className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs text-foreground-subtle text-start px-8">
            <span className="font-semibold">{t('about.version')}</span>
            <span>{version}</span>
            <span className="font-semibold">{t('about.os')}</span>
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

          <div className="mt-2 text-xs text-foreground-subtle leading-relaxed">
            <p>
              &copy; {new Date().getFullYear()} Sports Data Analytics Lab ·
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
