import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Gauge,
  MousePointer2,
  Redo2,
  Share,
  Trash2,
  Undo2,
  X,
} from 'lucide-react'

import { cn } from '@/lib/utils'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useVfxStore } from '@/features/vfx/store/vfxStore'
import type { BurnInQualityPreset } from '@/features/vfx/lib/burnInExport'

interface EditorHeaderProps {
  burnInQuality: BurnInQualityPreset
  onBurnInQualityChange: (quality: BurnInQualityPreset) => void
  isExportingBurnIn: boolean
  burnInProgress: number
  onExportBurnIn: () => void
  /** A smooth-playback proxy is encoding in the background for this clip. */
  proxyGenerating?: boolean
  /** Proxy encode progress in [0,100]. */
  proxyProgress?: number
}

/** Slim top header for the editor view. Mirrors the ClipsList header height. */
export function EditorHeader({
  burnInQuality,
  onBurnInQualityChange,
  isExportingBurnIn,
  burnInProgress,
  onExportBurnIn,
  proxyGenerating = false,
  proxyProgress = 0,
}: EditorHeaderProps) {
  const { t } = useTranslation()
  const canUndo = useVfxStore(s => s.past.length > 0)
  const canRedo = useVfxStore(s => s.future.length > 0)
  const selectedTool = useVfxStore(s => s.selectedTool)
  const hasEffects = useVfxStore(s => s.effects.length > 0)
  const selectActive = selectedTool === 'select'
  const [confirmClear, setConfirmClear] = useState(false)

  return (
    <header className="grid h-9 grid-cols-[minmax(0,1fr)_15rem] border-b border-border bg-workspace">
      <div className="flex min-w-0 items-center justify-between gap-2 px-2">
        <div className="flex items-center gap-0.5">
          <HistoryButton
            icon={Undo2}
            title={t('telestration.editor.undo')}
            disabled={!canUndo}
            onClick={() => useVfxStore.getState().undo()}
          />
          <HistoryButton
            icon={Redo2}
            title={t('telestration.editor.redo')}
            disabled={!canRedo}
            onClick={() => useVfxStore.getState().redo()}
          />
        </div>

        <div className="flex items-center gap-1">
          {proxyGenerating && <ProxyEncodeIndicator progress={proxyProgress} />}
          <HeaderToolButton
            icon={isExportingBurnIn ? X : Share}
            title={
              isExportingBurnIn
                ? `${t('common.cancel')} · ${Math.round(burnInProgress)}%`
                : t('telestration.export.burnIn')
            }
            active={isExportingBurnIn}
            onClick={onExportBurnIn}
          />
          <select
            value={burnInQuality}
            onChange={e =>
              onBurnInQualityChange(e.target.value as BurnInQualityPreset)
            }
            disabled={isExportingBurnIn}
            aria-label={t('telestration.export.quality')}
            title={
              isExportingBurnIn
                ? `${t('telestration.export.burnIn')} ${Math.round(burnInProgress)}%`
                : t('telestration.export.quality')
            }
            className="h-6 w-24 cursor-pointer rounded border border-border bg-workspace px-2 text-xs text-foreground hover:bg-panel-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            <option value="fast">{t('telestration.export.qualityFast')}</option>
            <option value="balanced">
              {t('telestration.export.qualityBalanced')}
            </option>
            <option value="highQuality">
              {t('telestration.export.qualityHigh')}
            </option>
          </select>
        </div>
      </div>

      <div className="flex items-center gap-0.5 border-l border-border px-2">
        <HeaderToolButton
          icon={MousePointer2}
          title={t('telestration.vfx.select')}
          active={selectActive}
          onClick={() =>
            useVfxStore.getState().setTool(selectActive ? 'none' : 'select')
          }
        />
        <HeaderToolButton
          icon={Trash2}
          title={t('telestration.vfx.clear')}
          disabled={!hasEffects}
          onClick={() => setConfirmClear(true)}
        />
      </div>

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('telestration.vfx.clearConfirmTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('telestration.vfx.clearConfirmBody')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => useVfxStore.getState().clearAll()}
            >
              {t('telestration.vfx.clearConfirmAction')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </header>
  )
}

/**
 * Quiet, non-blocking note that a smooth-playback proxy is being built. It is
 * deliberately not a toast or a modal: the original plays fine meanwhile, and
 * the only thing the analyst may notice is the picture getting lighter to
 * scrub partway through the session.
 */
function ProxyEncodeIndicator({ progress }: { progress: number }) {
  const { t } = useTranslation()
  const pct = Math.round(Math.min(Math.max(progress, 0), 100))
  const label = t('telestration.proxy.optimizing', { progress: pct })
  return (
    <span
      title={`${label} — ${t('telestration.proxy.optimizingHint')}`}
      aria-label={label}
      className="inline-flex h-6 items-center gap-1 rounded border border-border px-1.5 text-[10px] font-medium tabular-nums text-foreground-subtle"
    >
      <Gauge className="h-3 w-3 animate-pulse" />
      {pct}%
    </span>
  )
}

interface HistoryButtonProps {
  icon: typeof Undo2
  title: string
  disabled: boolean
  onClick: () => void
}

function HistoryButton({
  icon: Icon,
  title,
  disabled,
  onClick,
}: HistoryButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      className={cn(
        'inline-flex h-6 w-6 items-center justify-center rounded transition-colors',
        'text-foreground-subtle hover:bg-panel-hover hover:text-foreground',
        'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-foreground-subtle'
      )}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  )
}

interface HeaderToolButtonProps {
  icon: typeof Undo2
  title: string
  active?: boolean
  disabled?: boolean
  onClick: () => void
}

function HeaderToolButton({
  icon: Icon,
  title,
  active,
  disabled,
  onClick,
}: HeaderToolButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={cn(
        'inline-flex h-6 w-6 items-center justify-center rounded transition-colors',
        active
          ? 'bg-panel-raised text-foreground'
          : 'text-foreground-subtle hover:bg-panel-hover hover:text-foreground',
        'disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent'
      )}
    >
      <Icon className="h-3.5 w-3.5" />
    </button>
  )
}
