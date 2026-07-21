import { useEffect, useRef, useState } from 'react'

import { logger } from '@/lib/logger'
import { commands } from '@/lib/bindings'

export interface ProxySource {
  /** The path to feed `<video>` (via `convertFileSrc`): a ready proxy when one
   *  exists, else the original clip. `null` until resolved. */
  playbackPath: string | null
  /** The clip's true source resolution — the space the calibration homography
   *  lives in. Threaded into the overlay draw context so carpet/distance
   *  effects stay correct while a lower-res proxy plays. `null` until probed. */
  sourceDims: { width: number; height: number } | null
  /** A proxy is being encoded in the background (for the next open). */
  generating: boolean
}

interface Resolved {
  /** The clip this result belongs to — render trusts it only when it matches
   *  the current `clipPath`, which gives an automatic reset on clip change
   *  without a synchronous setState in the effect. */
  forClip: string | null
  proxyPath: string | null
  sourceDims: { width: number; height: number } | null
  generating: boolean
}

const EMPTY: Resolved = {
  forClip: null,
  proxyPath: null,
  sourceDims: null,
  generating: false,
}

/**
 * Resolve the smoothest playback source for a clip: a 1080p proxy when one is
 * already built, otherwise the original (played immediately) while a proxy
 * encodes in the background for next time.
 *
 * Deliberately does NOT hot-swap the `<video>` element mid-session when the
 * background encode finishes — that would reset playback position. The proxy
 * simply kicks in the next time the clip is opened, which is the low-risk
 * behaviour for a first cut.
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
      const { sourceWidth, sourceHeight, proxyPath, needsGeneration } = res.data
      setResolved({
        forClip: clipPath,
        proxyPath: proxyPath ?? null,
        sourceDims: { width: sourceWidth, height: sourceHeight },
        generating: needsGeneration,
      })
      if (!proxyPath && needsGeneration) {
        // Background encode for next open — never swap the current element.
        const gen = await commands.generateProxy(projectDir, clipPath)
        if (token !== tokenRef.current) return
        if (gen.status === 'ok') {
          logger.info('[proxy] built for next open', { path: gen.data })
        } else {
          logger.warn('[proxy] generation failed; original stays in use', {
            error: gen.error,
          })
        }
        setResolved(s =>
          s.forClip === clipPath ? { ...s, generating: false } : s
        )
      }
    })()
  }, [projectDir, clipPath])

  // Derive during render: only trust the async result when it's for the clip
  // currently requested (otherwise fall back to the original, no reset needed).
  const isCurrent = resolved.forClip === clipPath && clipPath != null
  return {
    playbackPath: isCurrent ? (resolved.proxyPath ?? clipPath) : clipPath,
    sourceDims: isCurrent ? resolved.sourceDims : null,
    generating: isCurrent ? resolved.generating : false,
  }
}
