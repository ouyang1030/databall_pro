import { useEffect, useRef, useState } from 'react'

import { commands, type FrameIndex } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'

/**
 * Load the cached per-frame PTS index for a video, building it in the
 * background when needed. Late results from an earlier video are ignored.
 *
 * Building decodes the whole video, which takes minutes for a full match.
 * Until it lands the result is an index with the container's frame rate and
 * no PTS list, so frames are numbered at the video's own rate meanwhile
 * rather than at the 30 fps assumed when nothing is known.
 */
export function useFrameIndex(
  projectDir: string | null,
  videoPath: string | null,
  revision = 0
): FrameIndex | null {
  const [state, setState] = useState<{
    requestKey: string
    index: FrameIndex
  }>()
  const tokenRef = useRef(0)

  useEffect(() => {
    const token = ++tokenRef.current
    if (!projectDir || !videoPath) return
    const requestKey = `${videoPath}:${revision}`

    void (async () => {
      const result = await commands.probeFrameRate(videoPath)
      if (token !== tokenRef.current) return
      if (result.status === 'ok' && result.data > 0) {
        const rateOnly = { fps: result.data, count: 0, ptsMs: [] }
        // The full index may have come from its cache first; keep it.
        setState(current =>
          current?.requestKey === requestKey
            ? current
            : { requestKey, index: rateOnly }
        )
      }
    })()
    void (async () => {
      const result = await commands.buildFrameIndex(projectDir, videoPath)
      if (token !== tokenRef.current) return
      if (result.status === 'ok') {
        setState({ requestKey, index: result.data })
      } else {
        logger.warn('[frameIndex] build failed; fps stepping in use', {
          error: result.error,
        })
      }
    })()
  }, [projectDir, videoPath, revision])

  return state?.requestKey === `${videoPath}:${revision}` ? state.index : null
}
