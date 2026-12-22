import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { Check, Columns3, Copy } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useAsyncListener } from '@/hooks/useAsyncListener'
import {
  emitMatrixRequest,
  onMatrixSnapshot,
  type MatrixWindowRequest,
  type MatrixWindowSnapshot,
} from '@/lib/cross-window-sync'
import { logger } from '@/lib/logger'
import { ClipPlaylistBar } from './ClipPlaylistBar'
import { QualifierMatrixTable } from './QualifierMatrixTable'
import { TimelineFilterBar } from './TimelineFilterBar'
import { TimelineFilterMenu } from './TimelineFilterMenu'
import { TimelineRowControl } from './TimelineRowControl'
import { trackGroupLabel } from '../utils/groupAnnotations'
import { sourceName } from '../utils/filterText'
import { newerSnapshot } from '../utils/matrixWindow'
import { matrixTsv } from '../utils/qualifierMatrix'
import { filterCount, type TimelineFilter } from '../utils/timelineFilter'

/** Requests sent until the main window answers, as the Code Window does. */
const HANDSHAKE_RETRIES_MS = [500, 1500, 3000]

const send = (request: MatrixWindowRequest) => {
  void emitMatrixRequest(request).catch(error =>
    logger.warn('Matrix window request failed', { error })
  )
}

/**
 * The qualifier Matrix window. It shows what the main window sends and sends
 * the user's actions back; it reads and writes no project data itself.
 */
export function QualifierMatrixWindow() {
  const { t } = useTranslation()
  const [snapshot, setSnapshot] = useState<MatrixWindowSnapshot | null>(null)
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null)
  const answeredRef = useRef(false)

  useAsyncListener(
    onMatrixSnapshot,
    next => {
      answeredRef.current = true
      setSnapshot(current => newerSnapshot(current, next))
    },
    { label: 'matrix snapshots' }
  )

  useEffect(() => {
    send({ kind: 'snapshot' })
    const timers = HANDSHAKE_RETRIES_MS.map(delay =>
      setTimeout(() => {
        if (!answeredRef.current) send({ kind: 'snapshot' })
      }, delay)
    )
    return () => timers.forEach(timer => clearTimeout(timer))
  }, [])

  const baseTitle = t('matrix.title')
  const title = snapshot?.project
    ? `${baseTitle} — ${snapshot.project.name}`
    : baseTitle
  useEffect(() => {
    try {
      void getCurrentWindow()
        .setTitle(title)
        .catch(error => logger.warn('Matrix window title failed', { error }))
    } catch (error) {
      logger.warn('Matrix window title failed', { error })
    }
  }, [title])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(null), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  if (
    !snapshot?.project ||
    !snapshot.matrix ||
    !snapshot.rows ||
    !snapshot.options
  )
    return (
      <div className="flex h-full items-center justify-center bg-background p-4 text-center text-sm text-muted-foreground">
        {snapshot ? t('matrix.noProject') : t('matrix.connecting')}
      </div>
    )

  const projectId = snapshot.project.id
  const { matrix, playlist } = snapshot
  const hidden = snapshot.hiddenGroups
  const groupName = (group: string | null) => group ?? t('qualifiers.ungrouped')
  const blockedReason =
    snapshot.blocked === 'noVideo'
      ? t('matrix.blockedNoVideo')
      : snapshot.blocked === 'retag'
        ? t('matrix.blockedRetag')
        : null
  const changeFilter = (filter: TimelineFilter) =>
    send({ kind: 'filter', projectId, filter })

  const copy = async () => {
    try {
      await writeText(
        matrixTsv(
          matrix,
          row => trackGroupLabel(row.label, t),
          t('matrix.total'),
          source => sourceName(source, t)
        )
      )
      setCopied('ok')
    } catch (error) {
      logger.warn('Matrix copy failed', { error })
      setCopied('failed')
    }
  }

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-panel px-2">
        <div className="ms-auto flex min-w-0 items-center gap-1">
          {playlist && (
            <ClipPlaylistBar
              source={playlist}
              index={playlist.index}
              count={playlist.count}
              onPrevious={() =>
                send({ kind: 'playlist', projectId, action: 'previous' })
              }
              onNext={() =>
                send({ kind: 'playlist', projectId, action: 'next' })
              }
              onClose={() =>
                send({ kind: 'playlist', projectId, action: 'close' })
              }
            />
          )}
          <TimelineFilterMenu
            filter={snapshot.filter}
            options={snapshot.options}
            onChange={changeFilter}
          />
          {matrix.groups.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-6 gap-1 px-2 text-xs"
                  title={t('matrix.groupsHint')}
                >
                  <Columns3 className="h-3 w-3" aria-hidden="true" />
                  {t('matrix.groups')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-80 w-56">
                <DropdownMenuLabel className="text-xs">
                  {t('matrix.groupsHint')}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {matrix.groups.map(group => (
                  <DropdownMenuCheckboxItem
                    key={JSON.stringify(group)}
                    className="text-xs"
                    checked={!hidden.includes(group)}
                    onSelect={e => e.preventDefault()}
                    onCheckedChange={shown =>
                      send({
                        kind: 'hiddenGroups',
                        projectId,
                        groups: shown
                          ? hidden.filter(g => g !== group)
                          : [...hidden, group],
                      })
                    }
                  >
                    <span className="truncate">{groupName(group)}</span>
                  </DropdownMenuCheckboxItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-xs"
                  disabled={hidden.length === 0}
                  onSelect={() =>
                    send({ kind: 'hiddenGroups', projectId, groups: [] })
                  }
                >
                  {t('matrix.showAll')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-2 text-xs"
            onClick={() => void copy()}
          >
            {copied === 'ok' ? (
              <Check className="h-3 w-3" aria-hidden="true" />
            ) : (
              <Copy className="h-3 w-3" aria-hidden="true" />
            )}
            {copied === 'ok'
              ? t('matrix.copied')
              : copied === 'failed'
                ? t('matrix.copyFailed')
                : t('matrix.copy')}
          </Button>
        </div>
      </div>
      <TimelineFilterBar
        filter={snapshot.filter}
        teams={snapshot.options.teams}
        onChange={changeFilter}
      />
      <div className="min-h-0 flex-1 overflow-auto">
        <QualifierMatrixTable
          matrix={matrix}
          corner={
            <TimelineRowControl
              rows={snapshot.rows}
              onGroupingChange={mode =>
                send({ kind: 'grouping', projectId, mode })
              }
            />
          }
          playlist={playlist}
          blockedReason={blockedReason}
          onPlay={(row, column) =>
            send({ kind: 'play', projectId, row, column })
          }
        />
        {matrix.sections.length === 0 && (
          <p className="p-4 text-xs italic text-muted-foreground">
            {filterCount(snapshot.filter) > 0
              ? t('timeline.filter.noMatch')
              : t('matrix.empty')}
          </p>
        )}
      </div>
    </div>
  )
}
