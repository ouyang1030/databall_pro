import { useCallback, useEffect, useState } from 'react'
import { readDir } from '@tauri-apps/plugin-fs'
import { join } from '@tauri-apps/api/path'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import i18n from '@/i18n/config'

import { logger } from '@/lib/logger'
import type { Clip } from '../types'

const VIDEO_EXT = /\.(mp4|mov|avi|mkv|webm|m4v)$/i

export interface ClipDiscovery {
  /** `?projectDir=` from the window URL, or null if absent. */
  projectDir: string | null
  /** Currently active directory being displayed (custom dir or project dir). */
  activeDir: string | null
  /** Clips found under the active directory, newest-first by name. */
  clips: Clip[]
  loading: boolean
  /** Non-fatal read error. */
  loadError: string | null
  /** Prompt dialog to open a custom directory. */
  openCustomDir: () => Promise<void>
  /** Re-scan current active directory. */
  refresh: () => void
  /** Replace the clips array with a reordered version (drag-and-drop). */
  reorderClips: (reordered: Clip[]) => void
}

const scanFolder = async (dirPath: string): Promise<Clip[]> => {
  const entries = await readDir(dirPath)
  const videos = await Promise.all(
    entries
      .filter(e => e.isFile && VIDEO_EXT.test(e.name))
      .map(async e => ({
        name: e.name,
        path: await join(dirPath, e.name),
      }))
  )
  videos.sort((a, b) => b.name.localeCompare(a.name))
  return videos
}

// ── Persisted drag-and-drop ordering ──────────────────────────────────────
// The user's manual clip order is a lightweight per-directory UI preference,
// so it lives in localStorage keyed by the directory path rather than the DB.
const ORDER_KEY_PREFIX = 'telestration:clipOrder:'
// LRU cap so the key set can't grow without bound across every directory ever
// opened. Real dirs are absolute paths, so this reserved key can't collide.
const RECENCY_KEY = `${ORDER_KEY_PREFIX}__dirs__`
const MAX_REMEMBERED_DIRS = 50

const orderKey = (dir: string): string => `${ORDER_KEY_PREFIX}${dir}`

/** Read the LRU list of directories that have a saved order (oldest first). */
const readRecency = (): string[] => {
  try {
    const raw = localStorage.getItem(RECENCY_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) && parsed.every(d => typeof d === 'string')
      ? (parsed as string[])
      : []
  } catch {
    return []
  }
}

/** Mark `dir` as most-recently used and evict order keys beyond the cap. */
const touchRecency = (dir: string): void => {
  try {
    const dirs = readRecency().filter(d => d !== dir)
    dirs.push(dir)
    while (dirs.length > MAX_REMEMBERED_DIRS) {
      const evicted = dirs.shift()
      if (evicted) localStorage.removeItem(orderKey(evicted))
    }
    localStorage.setItem(RECENCY_KEY, JSON.stringify(dirs))
  } catch (err) {
    logger.warn('[telestration] failed to prune clip-order history', {
      error: err,
    })
  }
}

/** Read the saved path order for a directory, or null if none/invalid. */
const readSavedOrder = (dir: string): string[] | null => {
  try {
    const raw = localStorage.getItem(orderKey(dir))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) && parsed.every(p => typeof p === 'string')
      ? (parsed as string[])
      : null
  } catch {
    return null
  }
}

/** Persist the current clip order for a directory. */
const writeSavedOrder = (dir: string, clips: readonly Clip[]): void => {
  try {
    localStorage.setItem(orderKey(dir), JSON.stringify(clips.map(c => c.path)))
    touchRecency(dir)
  } catch (err) {
    logger.warn('[telestration] failed to persist clip order', { error: err })
  }
}

/**
 * Reorder freshly-scanned clips to match the user's saved order. Clips present
 * in the saved order keep that order; clips new since the last save (unknown
 * paths) are appended in their default name-sorted position. Stale paths in the
 * saved order that no longer exist on disk are ignored.
 */
const applySavedOrder = (videos: Clip[], dir: string): Clip[] => {
  const saved = readSavedOrder(dir)
  if (!saved) return videos

  const rank = new Map(saved.map((path, i) => [path, i]))
  const known: Clip[] = []
  const fresh: Clip[] = []
  for (const clip of videos) {
    if (rank.has(clip.path)) known.push(clip)
    else fresh.push(clip)
  }
  known.sort((a, b) => (rank.get(a.path) ?? 0) - (rank.get(b.path) ?? 0))
  return [...known, ...fresh]
}

/**
 * Resolve the active project directory from the window URL and discover the
 * trimmed clips inside it or a user-selected custom directory.
 */
export function useClipDiscovery(): ClipDiscovery {
  const [projectDir, setProjectDir] = useState<string | null>(null)
  const [customDir, setCustomDir] = useState<string | null>(null)
  const [clips, setClips] = useState<Clip[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [refreshTrigger, setRefreshTrigger] = useState(0)

  const activeDir = customDir ?? projectDir

  // Read projectDir from the URL on mount.
  useEffect(() => {
    const dir = new URLSearchParams(window.location.search).get('projectDir')
    setProjectDir(dir)
    if (!dir && !customDir) setLoading(false)
  }, [customDir])

  const refresh = useCallback(() => {
    setRefreshTrigger(prev => prev + 1)
  }, [])

  const reorderClips = useCallback(
    (reordered: Clip[]) => {
      setClips(reordered)
      if (activeDir) writeSavedOrder(activeDir, reordered)
    },
    [activeDir]
  )

  const openCustomDir = useCallback(async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: i18n.t('telestration.list.selectDir', {
          defaultValue: 'Select Clips Directory',
        }),
      })
      if (selected && typeof selected === 'string') {
        setCustomDir(selected)
      }
    } catch (err) {
      logger.error('[telestration] failed to open folder dialog', {
        error: err,
      })
    }
  }, [])

  // Discover clips under customDir or projectDir/clips/ (known video extensions only).
  useEffect(() => {
    if (!activeDir) {
      setClips([])
      setLoading(false)
      return
    }

    let cancelled = false
    setLoading(true)
    setLoadError(null)

    const discover = async () => {
      try {
        let videos: Clip[] = []

        if (customDir) {
          try {
            videos = await scanFolder(customDir)
            if (videos.length === 0) {
              try {
                const subClips = await join(customDir, 'clips')
                const subVideos = await scanFolder(subClips)
                if (subVideos.length > 0) {
                  videos = subVideos
                }
              } catch {
                // Ignore missing subfolder
              }
            }
          } catch (err) {
            try {
              const subClips = await join(customDir, 'clips')
              videos = await scanFolder(subClips)
            } catch {
              throw err
            }
          }
        } else if (projectDir) {
          try {
            const clipsDir = await join(projectDir, 'clips')
            videos = await scanFolder(clipsDir)
          } catch {
            try {
              videos = await scanFolder(projectDir)
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              if (/(no such file|not found|cannot find)/i.test(msg)) {
                videos = []
              } else {
                throw err
              }
            }
          }
        }

        if (!cancelled) setClips(applySavedOrder(videos, activeDir))
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (/(no such file|not found|cannot find)/i.test(msg)) {
          if (!cancelled) setClips([])
        } else {
          logger.warn('[telestration] failed to read clips dir', { error: err })
          if (!cancelled) setLoadError(msg)
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }

    void discover()
    return () => {
      cancelled = true
    }
  }, [activeDir, customDir, projectDir, refreshTrigger])

  return {
    projectDir,
    activeDir,
    clips,
    loading,
    loadError,
    openCustomDir,
    refresh,
    reorderClips,
  }
}
