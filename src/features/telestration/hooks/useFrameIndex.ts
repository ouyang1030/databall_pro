import { useEffect, useRef, useState } from 'react'

import { logger } from '@/lib/logger'
import { commands, type FrameIndex } from '@/lib/bindings'

/**
 * Load (build + cache in Rust) the per-frame PTS index for a clip, for
 * frame-accurate seeking and stepping. Builds in the background: consumers use
 * fps math until it resolves, then upgrade to exact per-frame timestamps.
 *
 * Returns `null` until the index is available for the *current* clip; a late
 * result from a previous clip is dropped via a token guard.
 */
export function useFrameIndex(
  projectDir: string | null,
  clipPath: string | null
): FrameIndex | null {
  const [state, setState] = useState<{
    clip: string | null
    index: FrameIndex
  }>()
  const tokenRef = useRef(0)

  useEffect(() => {
    const token = ++tokenRef.current
    if (!projectDir || !clipPath) return
    void (async () => {
      const res = await commands.buildFrameIndex(projectDir, clipPath)
      if (token !== tokenRef.current) return
      if (res.status === 'ok') {
        setState({ clip: clipPath, index: res.data })
      } else {
        logger.warn('[frameIndex] build failed; fps stepping in use', {
          error: res.error,
        })
      }
    })()
  }, [projectDir, clipPath])

  // Only trust the result when it's for the clip currently requested.
  return state && state.clip === clipPath ? state.index : null
}
