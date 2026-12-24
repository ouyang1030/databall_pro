import { useEffect, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'

import { logger } from '@/lib/logger'
import { commands } from '@/lib/tauri-bindings'
import { buildProxy } from '../lib/proxy'

export interface ProxySource {
  /** The path the `<video>` element opens with (via `convertFileSrc`): a ready
   *  proxy when one already existed, else the original clip. `null` until
   *  resolved. A proxy that finishes encoding *during* the session arrives
   *  through `swapTarget` instead, so this prop stays stable and React never
   *  reloads the element behind the swap's back. */
  playbackPath: string | null
  /** The clip's true source resolution — the space the calibration homography
   *  lives in. Threaded into the overlay draw context so carpet/distance
   *  effects stay correct while a lower-res proxy plays. `null` until probed. */
  sourceDims: { width: number; height: number } | null
  /** The clip's true duration in ms, probed from the ORIGINAL. The `<video>`
   *  element reports the proxy's duration, which is a re-encode and can differ
   *  by a few frames — enough for `overlay=shortest=1` to clip the export's
   *  tail. `null` until probed. */
  sourceDurationMs: number | null
  /** A proxy is being encoded in the background. */
  generating: boolean
  /** Encode progress in [0,100] while `generating`. */
  progress: number
  /** A proxy that finished encoding this session and is not yet playing —
   *  the hot-swap candidate. `null` when there is nothing to swap to. */
  swapTarget: string | null
}

interface Resolved {
  /** The clip this result belongs to — render trusts it only when it matches
   *  the current `clipPath`, which gives an automatic reset on clip change
   *  without a synchronous setState in the effect. */
  forClip: string | null
  /** Proxy that already existed when the clip was opened: no swap needed. */
  openedWithProxy: string | null
  /** Proxy built during this session: a swap candidate. */
  builtProxy: string | null
  sourceDims: { width: number; height: number } | null
  sourceDurationMs: number | null
  generating: boolean
  progress: number
}

const EMPTY: Resolved = {
  forClip: null,
  openedWithProxy: null,
  builtProxy: null,
  sourceDims: null,
  sourceDurationMs: null,
  generating: false,
  progress: 0,
}

/**
 * Resolve the smoothest playback source for a clip: a 1080p proxy when one is
 * already built, otherwise the original (played immediately) while a proxy
 * encodes in the background. An HDR clip has a proxy at any size, in the colours
 * of its export.
 *
 * The element opens on `playbackPath` and that value does not change while the
 * clip is open. A proxy finishing mid-session is published as `swapTarget`
 * instead, because swapping a `<video>` source through a React prop resets the
 * playback position: the swap has to read the element's state first, which
 * only an imperative handover can do (see `usePlaybackSourceSwap`).
 */
export function useProxySource(
  projectDir: string | null,
  clipPath: string | null
): ProxySource {
  const [resolved, setResolved] = useState<Resolved>(EMPTY)
  // Bumped on every (projectDir, clipPath) change so a late async result from a
  // previous clip can't clobber the current one.
  const tokenRef = useRef(0)

  useEffect(() => {
    const token = ++tokenRef.current
    if (!projectDir || !clipPath) return

    void (async () => {
      const res = await commands.getProxyStatus(projectDir, clipPath)
      if (token !== tokenRef.current) return
      if (res.status !== 'ok') {
        logger.warn('[proxy] status failed; playing original', {
          error: res.error,
        })
        return
      }
      const {
        sourceWidth,
        sourceHeight,
        sourceDurationMs,
        proxyPath,
        needsGeneration,
      } = res.data
      setResolved({
        forClip: clipPath,
        openedWithProxy: proxyPath ?? null,
        builtProxy: null,
        sourceDims: { width: sourceWidth, height: sourceHeight },
        sourceDurationMs: sourceDurationMs > 0 ? sourceDurationMs : null,
        generating: needsGeneration,
        progress: 0,
      })
      if (!proxyPath && needsGeneration) {
        const gen = await buildProxy(projectDir, clipPath)
        if (token !== tokenRef.current) return
        if (gen.status === 'ok') {
          logger.info('[proxy] built; offering hot-swap', { path: gen.data })
          setResolved(s =>
            s.forClip === clipPath
              ? { ...s, builtProxy: gen.data, generating: false, progress: 100 }
              : s
          )
        } else {
          logger.warn('[proxy] generation failed; original stays in use', {
            error: gen.error,
          })
          setResolved(s =>
            s.forClip === clipPath ? { ...s, generating: false } : s
          )
        }
      }
    })()
  }, [projectDir, clipPath])

  // Encode progress for the background indicator. Filtered by clip because one
  // window can move on while a previous clip's encode is still running.
  useEffect(() => {
    if (!clipPath) return
    let cancelled = false
    const unlisten = listen<{ videoPath: string; progress: number }>(
      'proxy-progress',
      event => {
        if (event.payload.videoPath !== clipPath) return
        setResolved(s =>
          s.forClip === clipPath
            ? { ...s, progress: event.payload.progress }
            : s
        )
      }
    )
    return () => {
      cancelled = true
      void unlisten.then(dispose => {
        if (cancelled) dispose()
      })
    }
  }, [clipPath])

  // Derive during render: only trust the async result when it's for the clip
  // currently requested (otherwise fall back to the original, no reset needed).
  const isCurrent = resolved.forClip === clipPath && clipPath != null
  return {
    playbackPath: isCurrent ? (resolved.openedWithProxy ?? clipPath) : clipPath,
    sourceDims: isCurrent ? resolved.sourceDims : null,
    sourceDurationMs: isCurrent ? resolved.sourceDurationMs : null,
    generating: isCurrent ? resolved.generating : false,
    progress: isCurrent ? resolved.progress : 0,
    swapTarget: isCurrent ? resolved.builtProxy : null,
  }
}
