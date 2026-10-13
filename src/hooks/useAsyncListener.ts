import { useEffect, useRef } from 'react'
import { logger } from '@/lib/logger'

interface AsyncListenerOptions {
  /** Subscribe only while true (default true). */
  enabled?: boolean
  /** Names the listener in the warning logged when registration fails. */
  label?: string
}

/**
 * Subscribes to an async event source (e.g. Tauri `listen` / `cross-window-sync`)
 * and cleans up reliably — even if the component unmounts before the subscription
 * promise resolves.
 *
 * @param subscribe Stable subscription function (e.g. an exported `onXxx` helper
 *   from `@/lib/cross-window-sync`). Avoid passing an unmemoized inline closure,
 *   which would re-subscribe on every render.
 */
export function useAsyncListener<Args extends unknown[]>(
  subscribe: (handler: (...args: Args) => void) => Promise<() => void>,
  handler: (...args: Args) => void,
  { enabled = true, label = 'an async event' }: AsyncListenerOptions = {}
): void {
  const handlerRef = useRef(handler)
  useEffect(() => {
    handlerRef.current = handler
  })

  useEffect(() => {
    if (!enabled) return
    let unlisten: (() => void) | null = null
    let cancelled = false

    subscribe((...args: Args) => {
      if (!cancelled) handlerRef.current(...args)
    })
      .then(fn => {
        if (cancelled) fn()
        else unlisten = fn
      })
      .catch(error => {
        if (!cancelled) {
          logger.warn(`Failed to subscribe to ${label}`, { error })
        }
      })

    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [subscribe, enabled, label])
}
