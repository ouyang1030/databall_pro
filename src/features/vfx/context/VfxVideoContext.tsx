/* eslint-disable react-refresh/only-export-components */
import { createContext, useContext, type ReactNode } from 'react'

/**
 * Shares the active Telestration `<video>` element with descendants that
 * need synchronous access to `currentTime` (the keyframe popover, future
 * scrubber widgets). Subscribing to `currentTime` changes is intentionally
 * NOT done here — that would cascade re-renders 60× per second. Consumers
 * should read `currentTime` only inside event handlers.
 */
const VfxVideoContext = createContext<HTMLVideoElement | null>(null)

export function VfxVideoProvider({
  value,
  children,
}: {
  value: HTMLVideoElement | null
  children: ReactNode
}) {
  return (
    <VfxVideoContext.Provider value={value}>
      {children}
    </VfxVideoContext.Provider>
  )
}

export function useVfxVideo(): HTMLVideoElement | null {
  return useContext(VfxVideoContext)
}
