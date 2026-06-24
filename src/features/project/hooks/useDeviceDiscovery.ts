import { useCallback, useEffect, useRef, useState } from 'react'

import { commands } from '@/lib/tauri-bindings'
import type { CameraDevice } from '@/lib/bindings'

interface Options {
  /** Whether discovery should be active.  The hook re-scans once each
   *  time `enabled` transitions from false → true, so callers can wire
   *  it to "user landed on the device tab" without paying for scans
   *  while a different tab is open. */
  enabled: boolean
  /** Resets the "already discovered" guard, forcing a fresh scan on the
   *  next `enabled` transition.  Caller bumps this when the dialog
   *  re-opens — a camera may have been plugged in or removed between
   *  sessions. */
  scanGeneration: number
}

export interface DeviceDiscovery {
  /** Devices reported by the backend, in FFmpeg discovery order. */
  devices: CameraDevice[]
  /** Backend scan in flight. */
  isDiscovering: boolean
  /** Error message — set when the scan failed or returned an empty list. */
  error: string | null
  /** Force a re-scan now (e.g. user hit a "Refresh devices" button). */
  refresh: () => void
}

/**
 * Backend camera discovery for the live-capture dialog.
 *
 * Extracted from `NewLiveProjectDialog` so the dialog shell doesn't
 * carry the "scan once per dialog session, surface empty-list as a
 * user-facing error" state machine — those are independent concerns
 * from the form fields.
 */
export function useDeviceDiscovery({
  enabled,
  scanGeneration,
}: Options): DeviceDiscovery {
  const [devices, setDevices] = useState<CameraDevice[]>([])
  const [isDiscovering, setIsDiscovering] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Guard against repeated scans within the same `scanGeneration`. Bump
  // the generation (caller-controlled) to force a fresh scan.
  const seenGenerationRef = useRef<number | null>(null)

  const discoverDevices = useCallback(async () => {
    setIsDiscovering(true)
    setError(null)
    try {
      const result = await commands.discoverLocalCameras()
      if (result.status === 'ok') {
        setDevices(result.data)
        if (result.data.length === 0) {
          setError(
            'No video capture devices found. Please connect a camera or capture card.'
          )
        }
      } else {
        setError(result.error.message)
      }
    } catch (e) {
      setError(`Device discovery failed: ${e}`)
    } finally {
      setIsDiscovering(false)
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    if (seenGenerationRef.current === scanGeneration) return
    seenGenerationRef.current = scanGeneration
    void discoverDevices()
  }, [enabled, scanGeneration, discoverDevices])

  const refresh = useCallback(() => {
    // Bypasses the generation guard — caller wants a fresh scan now.
    seenGenerationRef.current = null
    void discoverDevices()
  }, [discoverDevices])

  return { devices, isDiscovering, error, refresh }
}
