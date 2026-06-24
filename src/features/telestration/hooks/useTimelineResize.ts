import {
  useCallback,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react'

const TIMELINE_MIN_HEIGHT = 112
const TIMELINE_MAX_HEIGHT = 320
const TIMELINE_DEFAULT_HEIGHT = 156

interface BodyStyleSnapshot {
  cursor: string
  userSelect: string
}

// DOM side-effects kept in module scope so the React-Compiler-compiled hook
// doesn't flag direct writes to `document.body` (and so the save/restore pair
// can't drift apart).
function lockBodyForVerticalResize(): BodyStyleSnapshot {
  const previous: BodyStyleSnapshot = {
    cursor: document.body.style.cursor,
    userSelect: document.body.style.userSelect,
  }
  document.body.style.cursor = 'ns-resize'
  document.body.style.userSelect = 'none'
  return previous
}

function restoreBodyStyle(snapshot: BodyStyleSnapshot): void {
  document.body.style.cursor = snapshot.cursor
  document.body.style.userSelect = snapshot.userSelect
}

export interface TimelineResize {
  /** Current timeline height in px, clamped to [MIN, MAX]. */
  timelineHeight: number
  /** Pointer-down on the drag handle; tracks the drag on `window` and restores
   *  the body cursor / selection on release. */
  onResizePointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void
}

/**
 * Drag-to-resize state for the VFX timeline strip. Extracted from
 * `TelestrationPanel` — it's a self-contained window-pointer interaction with no
 * dependency on the editor's canvas/calibration refs.
 */
export function useTimelineResize(): TimelineResize {
  const [timelineHeight, setTimelineHeight] = useState(TIMELINE_DEFAULT_HEIGHT)

  const onResizePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()

      const startY = event.clientY
      const startHeight = timelineHeight
      const previous = lockBodyForVerticalResize()

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const nextHeight = startHeight + startY - moveEvent.clientY
        setTimelineHeight(
          Math.min(
            TIMELINE_MAX_HEIGHT,
            Math.max(TIMELINE_MIN_HEIGHT, nextHeight)
          )
        )
      }

      const handlePointerUp = () => {
        restoreBodyStyle(previous)
        window.removeEventListener('pointermove', handlePointerMove)
        window.removeEventListener('pointerup', handlePointerUp)
      }

      window.addEventListener('pointermove', handlePointerMove)
      window.addEventListener('pointerup', handlePointerUp, { once: true })
    },
    [timelineHeight]
  )

  return { timelineHeight, onResizePointerDown }
}
