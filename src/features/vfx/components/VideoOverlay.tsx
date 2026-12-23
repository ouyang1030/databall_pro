import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type MouseEventHandler,
  type PointerEventHandler,
} from 'react'
import { cn } from '@/lib/utils'

export interface VideoOverlayHandle {
  /** Underlying video element (null until mounted). */
  readonly video: HTMLVideoElement | null
  /** Overlay canvas element (null until mounted). */
  readonly canvas: HTMLCanvasElement | null
  /** Pictures the video has shown so far: changes with every new one. */
  readonly presentedFrames: number
  /**
   * Force one redraw via the registered `onFrame` callback.  Use this
   * after mutating the externally-held draw state (e.g. a ref the
   * `onFrame` closure reads from) while the video is paused — the rAF
   * loop is off then, so without an explicit tick the canvas would
   * lag behind state changes until the next play/seek event.
   *
   * No-op while the overlay is unmounted or before `loadedmetadata`.
   */
  tickOnce(): void
}

export interface VideoOverlayDimensions {
  /** CSS pixel width of the video display area. */
  width: number
  /** CSS pixel height of the video display area. */
  height: number
  /** Device pixel ratio in effect for the canvas backing store. */
  dpr: number
}

export interface VideoOverlayProps {
  /** Video source URL. For local files use `convertFileSrc(path)`. */
  src?: string
  /** Show native HTMLVideoElement controls. Defaults to true. */
  controls?: boolean
  className?: string
  /**
   * One-shot redraw fired on initial mount and every resize. Use for static
   * decorations that don't depend on currentTime. The canvas is already cleared
   * and DPR-transformed before this fires — draw in CSS pixels.
   */
  onResize?: (
    ctx: CanvasRenderingContext2D,
    dims: VideoOverlayDimensions
  ) => void
  /**
   * Per-frame redraw driven by requestAnimationFrame. Runs the loop while the
   * video is playing; outside that, paints once on mount, resize, seek, and
   * pause so a paused video still shows correct overlays. The canvas is
   * cleared before each call.
   */
  onFrame?: (
    ctx: CanvasRenderingContext2D,
    currentTimeSec: number,
    dims: VideoOverlayDimensions
  ) => boolean | undefined
  /**
   * When true the overlay canvas swallows pointer events (cursor becomes a
   * crosshair). Defaults to false so the underlying `<video>` controls remain
   * clickable; drawing tools flip this on while in edit mode.
   */
  interactive?: boolean
  /**
   * Resting cursor class while interactive. Defaults to `cursor-crosshair`
   * (drawing tools). The select tool passes `cursor-default` so the pointer is
   * a normal arrow, flipping to move/pointer inline only over an effect.
   */
  cursorClassName?: string
  onPointerDown?: PointerEventHandler<HTMLCanvasElement>
  onPointerMove?: PointerEventHandler<HTMLCanvasElement>
  onPointerUp?: PointerEventHandler<HTMLCanvasElement>
  onPointerCancel?: PointerEventHandler<HTMLCanvasElement>
  onLostPointerCapture?: PointerEventHandler<HTMLCanvasElement>
  onClick?: MouseEventHandler<HTMLCanvasElement>
  /**
   * Optional HTML overlay rendered inside the video/canvas wrapper (whose
   * top-left coincides with the canvas), so callers can position elements in
   * canvas CSS-pixel coordinates. The slot itself ignores pointer events; give
   * interactive children `pointer-events-auto`. Re-invoked on every resize with
   * the current display dimensions.
   */
  renderOverlay?: (dims: VideoOverlayDimensions) => React.ReactNode
}

/**
 * VideoOverlay — `<canvas>` layered over `<video>` with auto-sizing, HiDPI,
 * and a rAF render loop for per-frame VFX. All VFX drawing attaches via the
 * `onFrame` (dynamic) or `onResize` (static) callbacks.
 */
export const VideoOverlay = forwardRef<VideoOverlayHandle, VideoOverlayProps>(
  function VideoOverlay(
    {
      src,
      controls = true,
      className,
      onResize,
      onFrame,
      interactive = false,
      cursorClassName = 'cursor-crosshair',
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onLostPointerCapture,
      onClick,
      renderOverlay,
    },
    ref
  ) {
    const videoRef = useRef<HTMLVideoElement>(null)
    const canvasRef = useRef<HTMLCanvasElement>(null)
    const [dims, setDims] = useState<VideoOverlayDimensions>({
      width: 0,
      height: 0,
      dpr: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    })

    // Refs let the rAF loop read the latest dims/onFrame without tearing down
    // its event listeners every time the parent re-renders or resizes.
    const onFrameRef = useRef(onFrame)
    const dimsRef = useRef(dims)
    const tickOnceRef = useRef<(() => void) | null>(null)
    const presentedFramesRef = useRef(0)
    useEffect(() => {
      onFrameRef.current = onFrame
      // One-shot redraw so paused frames react to callback changes (e.g. when
      // consumers toggle a VFX layer while the video is paused).
      tickOnceRef.current?.()
    }, [onFrame])
    useEffect(() => {
      dimsRef.current = dims
    }, [dims])

    useImperativeHandle(
      ref,
      () => ({
        get video() {
          return videoRef.current
        },
        get canvas() {
          return canvasRef.current
        },
        get presentedFrames() {
          return presentedFramesRef.current
        },
        tickOnce() {
          tickOnceRef.current?.()
        },
      }),
      []
    )

    // Sync canvas size to video display size.
    useEffect(() => {
      const video = videoRef.current
      if (!video) return

      const syncDpr = () => {
        const dpr = window.devicePixelRatio || 1
        setDims(prev => (prev.dpr === dpr ? prev : { ...prev, dpr }))
      }
      let resolutionQuery: MediaQueryList | null = null
      const armResolutionQuery = () => {
        resolutionQuery?.removeEventListener('change', handleResolutionChange)
        syncDpr()
        resolutionQuery = window.matchMedia(
          `(resolution: ${window.devicePixelRatio || 1}dppx)`
        )
        resolutionQuery.addEventListener('change', handleResolutionChange)
      }
      const handleResolutionChange = () => armResolutionQuery()

      const ro = new ResizeObserver(entries => {
        const entry = entries[0]
        if (!entry) return
        const { width, height } = entry.contentRect
        const dpr = window.devicePixelRatio || 1
        setDims(prev =>
          prev.width === width && prev.height === height && prev.dpr === dpr
            ? prev
            : { width, height, dpr }
        )
      })
      ro.observe(video)
      window.addEventListener('resize', syncDpr)
      armResolutionQuery()
      return () => {
        ro.disconnect()
        window.removeEventListener('resize', syncDpr)
        resolutionQuery?.removeEventListener('change', handleResolutionChange)
      }
    }, [])

    // Apply dimensions, run the one-shot static redraw, and request a dynamic
    // redraw at the new size.
    useEffect(() => {
      const canvas = canvasRef.current
      if (!canvas || dims.width === 0 || dims.height === 0) return

      canvas.style.width = `${dims.width}px`
      canvas.style.height = `${dims.height}px`
      canvas.width = Math.round(dims.width * dims.dpr)
      canvas.height = Math.round(dims.height * dims.dpr)

      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.setTransform(dims.dpr, 0, 0, dims.dpr, 0, 0)
      ctx.clearRect(0, 0, dims.width, dims.height)
      onResize?.(ctx, dims)
      tickOnceRef.current?.()
    }, [dims, onResize])

    // Playback loop driving `onFrame`. Prefers `requestVideoFrameCallback`
    // (rVFC): it fires exactly when a decoded frame is presented and hands us
    // that frame's precise `mediaTime`, so overlays align to the *displayed*
    // frame instead of the ~1-frame-stale `currentTime` a rAF loop reads.
    // Falls back to rAF where rVFC is unavailable. Ticks once on
    // mount/seek/pause so paused frames still render.
    //
    // rVFC stays registered while paused. A seek can be over before its picture
    // is there — the macOS webview shows the first one after loading up to a
    // second later — and effects that copy the video need another draw then.
    useEffect(() => {
      const video = videoRef.current
      const canvas = canvasRef.current
      if (!video || !canvas) return

      const useRvfc = typeof video.requestVideoFrameCallback === 'function'
      let frameId = 0
      let rvfcHandle = 0
      let running = false

      // `timeSec`: the presented frame's mediaTime under rVFC, else the
      // element's currentTime (paused ticks / rAF fallback).
      const draw = (timeSec: number): boolean => {
        // Nobody announces new pictures without rVFC: take each for new.
        if (!useRvfc) presentedFramesRef.current += 1
        const ctx = canvas.getContext('2d')
        const cb = onFrameRef.current
        const d = dimsRef.current
        if (!ctx || !cb || d.width === 0 || d.height === 0) return false
        ctx.clearRect(0, 0, d.width, d.height)
        return cb(ctx, timeSec, d) === true
      }

      const rafLoop = () => {
        draw(video.currentTime)
        if (running) frameId = requestAnimationFrame(rafLoop)
      }
      const rvfcLoop = (
        _now: DOMHighResTimeStamp,
        meta: VideoFrameCallbackMetadata
      ) => {
        presentedFramesRef.current += 1
        rvfcHandle = video.requestVideoFrameCallback(rvfcLoop)
        if (running) draw(meta.mediaTime)
        else tickOnce()
      }

      const start = () => {
        if (running) return
        running = true
        if (!useRvfc) frameId = requestAnimationFrame(rafLoop)
      }

      const stop = () => {
        running = false
        if (frameId) {
          cancelAnimationFrame(frameId)
          frameId = 0
        }
      }

      const tickOnce = () => {
        if (running || frameId) return
        const drawPaused = () => {
          frameId = 0
          const wantsAnotherFrame = draw(video.currentTime)
          if (wantsAnotherFrame && video.paused) {
            frameId = requestAnimationFrame(drawPaused)
          }
        }
        frameId = requestAnimationFrame(drawPaused)
      }

      const handlePause = () => {
        stop()
        tickOnce()
      }

      tickOnceRef.current = tickOnce
      video.addEventListener('play', start)
      video.addEventListener('pause', handlePause)
      video.addEventListener('seeked', tickOnce)
      video.addEventListener('loadedmetadata', tickOnce)

      if (useRvfc) rvfcHandle = video.requestVideoFrameCallback(rvfcLoop)
      if (!video.paused && !video.ended) start()
      else tickOnce()

      return () => {
        stop()
        if (rvfcHandle) video.cancelVideoFrameCallback(rvfcHandle)
        tickOnceRef.current = null
        video.removeEventListener('play', start)
        video.removeEventListener('pause', handlePause)
        video.removeEventListener('seeked', tickOnce)
        video.removeEventListener('loadedmetadata', tickOnce)
      }
    }, [])

    return (
      <div className={cn('relative inline-block', className)}>
        <video
          ref={videoRef}
          crossOrigin="anonymous"
          src={src}
          controls={controls}
          className="block max-w-full max-h-full"
        />
        <canvas
          ref={canvasRef}
          className={cn(
            'absolute top-0 left-0',
            interactive ? cursorClassName : 'pointer-events-none'
          )}
          aria-hidden={!interactive}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onLostPointerCapture={onLostPointerCapture}
          onClick={onClick}
        />
        {renderOverlay && dims.width > 0 && dims.height > 0 && (
          <div className="pointer-events-none absolute top-0 left-0 h-full w-full">
            {renderOverlay(dims)}
          </div>
        )}
      </div>
    )
  }
)
