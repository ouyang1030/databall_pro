import { useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useUIStore } from '@/store/ui-store'
import { Info, RefreshCw, Download, CheckCircle2, AlertCircle } from 'lucide-react'
import { check } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'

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
  const [updateState, setUpdateState] = useState<UpdateState>({ status: 'idle' })

  const version = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.1.0'

  const handleCheckUpdates = async () => {
    setUpdateState({ status: 'checking' })
    try {
      const update = await check()
      if (update) {
        setUpdateState({ status: 'available', version: update.version, body: update.body })
      } else {
        setUpdateState({ status: 'up-to-date' })
      }
    } catch (e) {
      setUpdateState({ status: 'error', message: String(e) })
    }
  }

  const handleDownloadInstall = async () => {
    if (updateState.status !== 'available') return
    try {
      const update = await check()
      if (!update) return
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
      setUpdateState({ status: 'error', message: String(e) })
    }
  }

  const handleRelaunch = async () => {
    await relaunch()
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
          <Button variant="outline" size="sm" className="gap-2 text-xs" disabled>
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
          <div className="flex flex-col items-center gap-2">
            <div className="text-xs text-amber-400 font-medium">
              Update available: v{updateState.version}
            </div>
            <Button size="sm" className="gap-2 text-xs" onClick={handleDownloadInstall}>
              <Download className="h-3 w-3" />
              Download &amp; Install
            </Button>
          </div>
        )
      case 'downloading':
        return (
          <div className="flex flex-col items-center gap-2 w-full max-w-[180px]">
            <div className="text-xs text-zinc-400">Downloading... {updateState.percent}%</div>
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
            <div className="text-xs text-emerald-400">Update downloaded! Restart to apply.</div>
            <Button size="sm" className="gap-2 text-xs" onClick={handleRelaunch}>
              Restart Now
            </Button>
          </div>
        )
      case 'error':
        return (
          <div className="flex items-center gap-2 text-xs text-red-400">
            <AlertCircle className="h-3 w-3 shrink-0" />
            <span className="truncate max-w-[200px]" title={updateState.message}>
              Update failed
            </span>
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
            Integrating Video Annotation and Tracking Data<br />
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
            <span>{window.navigator.userAgent.includes('Mac') ? 'WebKit (macOS)' : 'WebView'}</span>
            <span className="font-semibold">OS:</span>
            <span>{navigator.userAgent.includes('Mac') ? 'Darwin' : navigator.userAgent.includes('Win') ? 'Windows' : 'Linux'} {navigator.platform.includes('Intel') || navigator.userAgent.includes('Intel') ? 'x86_64' : 'arm64'}</span>
          </div>

          <div className="mx-auto h-px w-full max-w-[200px] bg-border my-1" />

          <div className="flex flex-col items-center gap-2">
            {renderUpdateSection()}
          </div>

          <div className="mt-2 text-xs text-zinc-500 leading-relaxed">
            <p>
              &copy; {new Date().getFullYear()} Data Analytics in Sports · University of Vienna.<br />
              All rights reserved.
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
