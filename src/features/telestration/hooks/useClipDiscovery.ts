import { useEffect, useState } from 'react'
import { readDir } from '@tauri-apps/plugin-fs'
import { join } from '@tauri-apps/api/path'

import { logger } from '@/lib/logger'
import type { Clip } from '../types'

const VIDEO_EXT = /\.(mp4|mov|avi|mkv|webm|m4v)$/i

export interface ClipDiscovery {
  /** `?projectDir=` from the window URL, or null if absent. */
  projectDir: string | null
  /** Clips found under `<projectDir>/clips/`, newest-first by name. */
  clips: Clip[]
  loading: boolean
  /** Non-fatal read error (a missing clips folder is treated as empty, not an
   *  error). */
  loadError: string | null
}

/**
 * Resolve the active project directory from the window URL and discover the
 * trimmed clips inside it. Extracted from `TelestrationPanel` so the panel body
 * isn't carrying filesystem-scanning concerns alongside the editor — the panel
 * just consumes `{ projectDir, clips, loading, loadError }`.
 */
export function useClipDiscovery(): ClipDiscovery {
  const [projectDir, setProjectDir] = useState<string | null>(null)
  const [clips, setClips] = useState<Clip[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  // Read projectDir from the URL on mount.
  useEffect(() => {
    const dir = new URLSearchParams(window.location.search).get('projectDir')
    setProjectDir(dir)
    if (!dir) setLoading(false)
  }, [])

  // Discover clips under <projectDir>/clips/ (known video extensions only).
  useEffect(() => {
    if (!projectDir) return
    let cancelled = false
    setLoading(true)
    setLoadError(null)

    const discover = async () => {
      try {
        const clipsDir = await join(projectDir, 'clips')
        const entries = await readDir(clipsDir)
        if (cancelled) return

        const videos = await Promise.all(
          entries
            .filter(e => e.isFile && VIDEO_EXT.test(e.name))
            .map(async e => ({
              name: e.name,
              path: await join(clipsDir, e.name),
            }))
        )
        // Newest first by name (clips named with frame ranges sort naturally).
        videos.sort((a, b) => b.name.localeCompare(a.name))
        if (!cancelled) setClips(videos)
      } catch (err) {
        // Folder may not exist yet (no clips trimmed) — treat as empty list,
        // not an error.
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
  }, [projectDir])

  return { projectDir, clips, loading, loadError }
}
