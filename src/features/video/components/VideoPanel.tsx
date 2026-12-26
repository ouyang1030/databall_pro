import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import {
  layoutOwnsArrowKeys,
  useCodeWindowStore,
} from '@/shared/stores/codeWindowStore'
/**
 * VideoPanel Component
 *
 * Renders the video player panel in the workspace using HTML5 video.
 * Shows placeholder when no project is open.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Play,
  Pause,
  Film,
  ChevronsLeft,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { showContextMenu } from '@/lib/context-menu'
import { useTranslation } from 'react-i18next'
import i18n from '@/i18n/config'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import {
  captureProjectGuard,
  useProjectStore,
} from '@/shared/stores/projectStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowBridgeStore } from '@/shared/stores/codeWindowBridgeStore'
import { useUndoStore } from '@/shared/stores/undoStore'
import { toast } from 'sonner'
import { useLiveStore } from '@/shared/stores/liveStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { commands } from '@/lib/tauri-bindings'
import { logger } from '@/lib/logger'
import { onTogglePlayback, onStepFrame } from '@/lib/cross-window-sync'
import { VideoTrimDialog } from './VideoTrimDialog'
import { LiveVideoPlayer } from './LiveVideoPlayer'
import { useAsyncListener } from '@/hooks/useAsyncListener'
import { useRenderCounter } from '@/hooks/useRenderCounter'
import { useFrameIndex } from '@/hooks/useFrameIndex'
import {
  adjacentFrameTime,
  effectiveFps,
  frameCount,
  frameOfTime,
  presentationTimeOfFrame,
  resolveDurationSec,
  timeOfFrame,
} from '@/features/vfx/lib/frameNav'

// Format duration in HH:MM:SS or MM:SS
const formatDurationDisplay = (seconds: number): string => {
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = Math.floor(seconds % 60)
  return h > 0
    ? `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
    : `${m}:${s.toString().padStart(2, '0')}`
}

export function VideoPanel() {
  useRenderCounter('VideoPanel')
  const { t } = useTranslation()
  const videoRef = useRef<HTMLVideoElement>(null)
  const currentProject = useProjectStore(state => state.currentProject)

  const liveStatus = useLiveStore(state => state.status)
  const isLive = liveStatus !== 'idle'
  const liveIndex = useLiveStore(state => state.liveIndex)
  const recordedSeconds = useLiveStore(state => state.recordedSeconds)

  const isPlaying = usePlaybackStore(state => state.isPlaying)
  const setPlaying = usePlaybackStore(state => state.setPlaying)
  const playbackSpeed = usePlaybackStore(state => state.playbackSpeed)
  const setPlaybackSpeed = usePlaybackStore(state => state.setPlaybackSpeed)
  const setCurrentFrame = usePlaybackStore(state => state.setCurrentFrame)
  const setVideoInfo = usePlaybackStore(state => state.setVideoInfo)
  const setFrameIndex = usePlaybackStore(state => state.setFrameIndex)

  const seekTrigger = usePlaybackStore(state => state.seekTrigger)
  const seekToFrame = usePlaybackStore(state => state.seekToFrame)
  const playRequest = usePlaybackStore(state => state.playRequest)

  const fps = usePlaybackStore(state => state.fps)
  const currentFrame = usePlaybackStore(state => state.currentFrame)
  const totalFrames = usePlaybackStore(state => state.totalFrames)
  const duration = usePlaybackStore(state => state.duration)
  const videoRevision = usePlaybackStore(state => state.videoRevision)

  const progressRef = useRef<HTMLDivElement>(null)

  const [trimDialogOpen, setTrimDialogOpen] = useState(false)
  const [videoError, setVideoError] = useState<string | null>(null)

  const videoPath = currentProject?.videoPath
  const fileIndex = useFrameIndex(
    currentProject?.projectDir ?? null,
    !isLive && videoPath ? videoPath : null,
    videoRevision
  )
  const frameIndex = isLive ? liveIndex : fileIndex
  const offset = isLive ? recordedSeconds : 0

  const projectDir = currentProject?.projectDir
  const projectId = currentProject?.id
  useEffect(() => {
    if (
      isLive ||
      !fileIndex?.ptsMs.length ||
      !projectDir ||
      !projectId ||
      !videoPath
    )
      return
    const inProject = captureProjectGuard()
    const resolve = async () => {
      const result = await commands.resolveLiveTagFrames(projectDir, videoPath)
      if (!inProject()) return
      if (result.status === 'error') {
        toast.error(result.error.message)
      } else if (result.data) {
        // History still contains estimates from the live timeline.
        useUndoStore.getState().clear()
        await useAnnotationStore
          .getState()
          .loadAnnotations(projectDir, projectId)
      }
    }
    const finish = () =>
      void resolve().catch(error => {
        if (inProject()) toast.error(String(error))
      })
    // A final toggle can still be queued when a short recording finishes.
    if (!useCodeWindowBridgeStore.getState().busy) return finish()
    const unsubscribe = useCodeWindowBridgeStore.subscribe(state => {
      if (state.busy) return
      unsubscribe()
      finish()
    })
    return unsubscribe
  }, [isLive, fileIndex, projectDir, projectId, videoPath])

  useEffect(() => {
    setFrameIndex(frameIndex)
    return () => setFrameIndex(null)
  }, [frameIndex, setFrameIndex])

  const [videoSrc, setVideoSrc] = useState<string | null>(null)
  const [isLoading, setIsLoading] = useState(!!videoPath)
  const isRepaintingRef = useRef(false)
  /** Play once the paused-seek repaint below has paused the video again. */
  const resumeAfterRepaintRef = useRef(false)
  const pendingSeekTimeRef = useRef<number | null>(null)

  // Convert file path to local media server URL asynchronously
  useEffect(() => {
    if (!videoPath) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setVideoSrc(null)
      setIsLoading(false)
      return
    }

    setIsLoading(true)
    let active = true
    const resolveUrl = async () => {
      try {
        const result = await commands.getMediaUrl(videoPath)
        if (active) {
          if (result.status === 'ok') {
            logger.info('Video source converted to local HTTP URL', {
              url: result.data,
              path: videoPath,
            })
            const separator = result.data.includes('?') ? '&' : '?'
            setVideoSrc(
              `${result.data}${separator}revision=${videoRevision.toString()}`
            )
          } else {
            logger.error('Failed to convert video path to HTTP URL', {
              error: result.error,
            })
            setVideoSrc(null)
          }
          setIsLoading(false)
        }
      } catch (err) {
        logger.error('Failed to resolve video path URL', { error: err })
        if (active) {
          setVideoSrc(null)
          setIsLoading(false)
        }
      }
    }

    resolveUrl()

    return () => {
      active = false
    }
  }, [videoPath, videoRevision])

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackSpeed
    }
  }, [playbackSpeed, isLive, videoSrc])

  const handledSeekRef = useRef<typeof seekTrigger>(null)
  useEffect(() => {
    if (!seekTrigger || !videoRef.current) return
    // Each request is carried out once. The frame index lands minutes after
    // a match is first opened, and re-running an old request then threw the
    // playhead back to wherever the user last jumped.
    if (handledSeekRef.current === seekTrigger) return
    handledSeekRef.current = seekTrigger
    const video = videoRef.current
    const targetTime = Math.max(
      0,
      timeOfFrame(frameIndex, seekTrigger.frame) - offset
    )

    if (Math.abs(video.currentTime - targetTime) <= 0.001) {
      return
    }

    if (video.seeking) {
      // Seek already in progress, queue this target time as the latest target
      pendingSeekTimeRef.current = targetTime
    } else {
      // Clear any pending seek and execute this seek immediately
      pendingSeekTimeRef.current = null
      video.currentTime = targetTime
    }
  }, [seekTrigger, frameIndex, offset])

  // Play or pause on request (a list of clips), each request once.
  const handledPlayRef = useRef<typeof playRequest>(null)
  useEffect(() => {
    if (!playRequest || handledPlayRef.current === playRequest) return
    handledPlayRef.current = playRequest
    const video = videoRef.current
    if (!video) return
    if (isRepaintingRef.current) {
      resumeAfterRepaintRef.current = playRequest.playing
      return
    }
    if (playRequest.playing && video.paused) {
      video.play().catch(err => {
        if (err.name !== 'AbortError') {
          logger.error('Failed to play video', { error: err })
        }
      })
    } else if (!playRequest.playing && !video.paused) {
      video.pause()
    }
  }, [playRequest])

  // These callbacks also feed global shortcut effects further down. Keeping a
  // stable identity avoids tearing down those listeners on every playhead
  // render while React's exhaustive-deps rule remains compiler-unaware.
  const togglePlayPause = useCallback(() => {
    const video = videoRef.current
    if (!video) return

    if (video.paused) {
      video.play().catch(err => {
        if (err.name !== 'AbortError') {
          logger.error('Failed to play video', { error: err })
        }
      })
    } else {
      video.pause()
    }
  }, [])

  const present = useCallback(
    (time: number) => {
      const seconds = time + offset
      const frame = frameOfTime(frameIndex, seconds)
      if (isLive) setCurrentFrame(frame, Math.round(seconds * 1000))
      else setCurrentFrame(frame)
    },
    [offset, frameIndex, isLive, setCurrentFrame]
  )

  const stepByFrame = useCallback(
    (direction: -1 | 1) => {
      const video = videoRef.current
      if (!video) return
      const targetTime = adjacentFrameTime(
        frameIndex,
        video.currentTime,
        direction,
        video.duration
      )
      video.pause()
      video.currentTime = targetTime
      present(targetTime)
    },
    [frameIndex, present]
  )

  // Event handlers
  const handlePlay = useCallback(() => {
    if (isRepaintingRef.current) return
    setPlaying(true)
  }, [setPlaying])

  const handlePause = useCallback(() => {
    if (isRepaintingRef.current) return
    setPlaying(false)
  }, [setPlaying])

  const handleTimeUpdate = useCallback(() => {
    const video = videoRef.current
    // While playing, the rAF loop below drives `currentFrame` smoothly;
    // `timeupdate` only fires ~4 Hz in WebKit, so letting it also write here
    // would just add coarse, redundant updates. Keep it for the paused case
    // (e.g. after a seek via the skip buttons) where there's no rAF loop.
    if (!video || !video.paused || video.seeking) return
    present(video.currentTime)
  }, [present])

  const handleSeeked = useCallback(() => {
    const video = videoRef.current
    if (!video) return

    // Check if there is a pending seek queued up. The position reached on
    // the way is not published: the playhead stays on the latest target.
    if (pendingSeekTimeRef.current !== null) {
      const nextTarget = pendingSeekTimeRef.current
      pendingSeekTimeRef.current = null
      video.currentTime = nextTarget
      return
    }

    present(video.currentTime)

    // Workaround for Safari/WebKit/Tauri to force frame repaint on seek while paused
    if (video.paused) {
      isRepaintingRef.current = true
      const resumeIfRequested = () => {
        if (!resumeAfterRepaintRef.current) return
        resumeAfterRepaintRef.current = false
        video.play().catch(err => {
          if (err.name !== 'AbortError') {
            logger.error('Failed to play video', { error: err })
          }
        })
      }
      video
        .play()
        .then(() => {
          video.pause()
          isRepaintingRef.current = false
          resumeIfRequested()
        })
        .catch(err => {
          isRepaintingRef.current = false
          if (err.name !== 'AbortError') {
            logger.error('Seeked force repaint play failed', { error: err })
          }
          resumeIfRequested()
        })
    }
  }, [present])

  const handleVideoError = useCallback(() => {
    const video = videoRef.current
    const mediaError = video?.error
    const message = mediaError
      ? t('video.panel.mediaError', {
          code: mediaError.code,
          message: mediaError.message || t('video.panel.unknownError'),
        })
      : t('video.panel.failedToLoad')
    logger.error('Video element error', {
      code: mediaError?.code,
      message: mediaError?.message,
      src: videoSrc,
    })
    setVideoError(message)
  }, [t, videoSrc])

  const handleProgressClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const bar = progressRef.current
    if (!bar || totalFrames <= 0) return
    const rect = bar.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const lastFrame = Math.max(0, totalFrames - 1)
    seekToFrame(Math.round(ratio * lastFrame))
  }

  const handleLoadedMetadata = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    setVideoError(null)
    logger.info('Video metadata loaded', {
      duration: video.duration,
      width: video.videoWidth,
      height: video.videoHeight,
    })
    const resolvedFps = effectiveFps(frameIndex)
    // A recorder-written WebM has no duration (`Infinity` here). Report an
    // unknown length and frame total until the frame index supplies both,
    // rather than letting `Infinity * fps` reach the store.
    const durationSec = resolveDurationSec(frameIndex, video.duration + offset)
    setVideoInfo({
      duration: durationSec ?? 0,
      fps: resolvedFps,
      filename: currentProject?.videoPath?.split(/[\\/]/).pop() || 'video',
      totalFrames:
        frameCount(frameIndex) ??
        (durationSec !== null ? Math.ceil(durationSec * resolvedFps) : 0),
    })
  }, [currentProject?.videoPath, frameIndex, setVideoInfo, offset])

  // The frame index can land after loadedmetadata. Upgrade the store without
  // waiting for another media event, and keep existing annotations in their
  // frame-number domain while navigation switches to exact PTS timestamps.
  useEffect(() => {
    const video = videoRef.current
    if (!frameIndex || !video) return
    const durationSec = resolveDurationSec(frameIndex, video.duration + offset)
    if (durationSec === null) return
    setVideoInfo({
      duration: durationSec,
      fps: effectiveFps(frameIndex),
      filename: currentProject?.videoPath?.split(/[\\/]/).pop() || 'video',
      totalFrames: frameCount(frameIndex) ?? undefined,
    })
  }, [currentProject?.videoPath, frameIndex, setVideoInfo, videoSrc, offset])

  // Follow the actual presented frame where the platform exposes rVFC. The
  // fallback keeps older WebViews working, and both paths cancel on element
  // replacement or unmount.
  useEffect(() => {
    if (!isPlaying) return
    const video = videoRef.current
    if (!video) return
    let lastFrame = -1
    const updateFrame = (mediaTime: number) => {
      const frame = frameOfTime(frameIndex, mediaTime + offset)
      if (frame !== lastFrame) {
        lastFrame = frame
        present(mediaTime)
      }
    }

    if (typeof video.requestVideoFrameCallback === 'function') {
      let callbackId = 0
      const onFrame: VideoFrameRequestCallback = (_now, metadata) => {
        // A frame presented before a seek must not pull the playhead back
        // from the seek's target.
        if (!video.seeking) updateFrame(metadata.mediaTime)
        callbackId = video.requestVideoFrameCallback(onFrame)
      }
      callbackId = video.requestVideoFrameCallback(onFrame)
      return () => video.cancelVideoFrameCallback(callbackId)
    }

    let rafId = 0
    const tick = () => {
      updateFrame(video.currentTime)
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [frameIndex, isLive, isPlaying, present, offset, videoSrc])

  // Handle Keyboard Shortcuts
  useEffect(() => {
    if (!videoSrc) return

    const handleKeyDown = (e: KeyboardEvent) => {
      // Ignore if typing in an input
      if (
        ['INPUT', 'TEXTAREA', 'SELECT'].includes(
          (e.target as HTMLElement).tagName
        ) ||
        (e.target instanceof HTMLElement && e.target.isContentEditable) ||
        (e.target as HTMLElement).closest('[role="dialog"]')
      ) {
        return
      }

      // Modifier combos belong to app-level shortcuts. Matching on `e.code`
      // alone meant ⌘K opened the command palette *and* started playback,
      // and ⌘J / ⌘L seeked ten frames on the way past.
      if (e.metaKey || e.ctrlKey || e.altKey) return

      // A modal owns the keyboard while it is open. The target check above
      // misses it whenever focus is still on the page behind the overlay,
      // which is exactly the frame in which the palette is opening.
      if (
        useUIStore.getState().commandPaletteOpen ||
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]'
        )
      ) {
        return
      }

      const boundTag =
        useCodeWindowStore.getState().shortcuts[e.key.toLowerCase()]
      if (
        useAnnotationRetagStore.getState().session &&
        boundTag &&
        boundTag.buttonType !== 'text'
      )
        return
      switch (e.code) {
        case 'Space':
        case 'KeyK':
          e.preventDefault()
          togglePlayPause()
          break
        case 'ArrowRight':
          // Nudging selected Code Window buttons in Edit mode.
          if (layoutOwnsArrowKeys()) break
          e.preventDefault()
          stepByFrame(1)
          break
        case 'ArrowLeft':
          if (layoutOwnsArrowKeys()) break
          e.preventDefault()
          stepByFrame(-1)
          break
        case 'KeyL':
          e.preventDefault()
          seekToFrame(usePlaybackStore.getState().currentFrame + 10)
          break
        case 'KeyJ':
          e.preventDefault()
          seekToFrame(usePlaybackStore.getState().currentFrame - 10)
          break
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [videoSrc, togglePlayPause, stepByFrame, seekToFrame])

  // Listen for playback controls from Code Window
  useAsyncListener(
    onTogglePlayback,
    () => {
      togglePlayPause()
    },
    { label: 'playback toggles' }
  )
  useAsyncListener(
    onStepFrame,
    direction => {
      stepByFrame(direction === 'forward' ? 1 : -1)
    },
    { label: 'frame steps' }
  )

  const handleContextMenu = async (e: React.MouseEvent) => {
    e.preventDefault()

    // Determine dynamic labels
    const isMuted = videoRef.current?.muted ?? false
    const isLooping = videoRef.current?.loop ?? false

    const ct = i18n.t.bind(i18n)
    await showContextMenu([
      {
        id: 'play-pause',
        label: isPlaying
          ? ct('video.contextMenu.pause')
          : ct('video.contextMenu.play'),
        accelerator: 'Space',
        action: togglePlayPause,
      },
      {
        id: 'loop',
        label: isLooping
          ? ct('video.contextMenu.disableLoop')
          : ct('video.contextMenu.enableLoop'),
        action: () => {
          if (videoRef.current) {
            videoRef.current.loop = !videoRef.current.loop
          }
        },
      },
      {
        id: 'pip',
        label: ct('video.contextMenu.pip'),
        action: () => {
          if (document.pictureInPictureElement) {
            document.exitPictureInPicture()
          } else if (videoRef.current) {
            videoRef.current.requestPictureInPicture()
          }
        },
      },
      {
        id: 'mute',
        label: isMuted
          ? ct('video.contextMenu.unmute')
          : ct('video.contextMenu.mute'),
        action: () => {
          if (videoRef.current) {
            videoRef.current.muted = !videoRef.current.muted
          }
        },
      },
      { type: 'separator' },
      {
        id: 'trim',
        label: ct('video.contextMenu.trim'),
        action: () => setTrimDialogOpen(true),
      },
      { type: 'separator' },
      {
        id: 'info-resolution',
        label: ct('video.contextMenu.resolution', {
          width: videoRef.current?.videoWidth ?? 0,
          height: videoRef.current?.videoHeight ?? 0,
        }),
        disabled: true,
        action: () => {
          /* Info display only */
        },
      },
      {
        id: 'info-duration',
        label: ct('video.contextMenu.duration', {
          duration: formatDurationDisplay(videoRef.current?.duration ?? 0),
        }),
        disabled: true,
        action: () => {
          /* Info display only */
        },
      },
      {
        id: 'info-fps',
        label: ct('video.contextMenu.frameRate', { fps }),
        disabled: true,
        action: () => {
          /* Info display only */
        },
      },
    ])
  }

  // No project open - show placeholder
  if (!videoPath) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-panel text-muted-foreground">
        <Film className="h-12 w-12 mb-4 opacity-30" />
        <p className="text-sm font-medium">{t('video.panel.title')}</p>
        <p className="mt-1 text-xs opacity-60">
          {t('video.panel.openProject')}
        </p>
      </div>
    )
  }

  // Error state - couldn't convert video path (only applicable for file playback when NOT loading)
  if (!isLive && !videoSrc && !isLoading) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-panel text-muted-foreground">
        <p className="text-sm font-medium text-red-400">
          {t('video.panel.error')}
        </p>
        <p className="mt-1 text-xs text-foreground-subtle">
          {t('video.panel.failedToLoad')}
        </p>
        <p className="mt-2 text-xs text-foreground-subtle max-w-xs text-center truncate">
          {videoPath}
        </p>
      </div>
    )
  }

  return (
    <>
      <div
        className="group/video relative h-full w-full bg-black flex items-center justify-center"
        onContextMenu={handleContextMenu}
      >
        {isLive ? (
          <LiveVideoPlayer
            videoRef={videoRef}
            data-testid="video-player-live"
            onPlay={handlePlay}
            onPause={handlePause}
            onTimeUpdate={handleTimeUpdate}
            onSeeked={handleSeeked}
            onLoadedMetadata={handleLoadedMetadata}
            onError={handleVideoError}
          />
        ) : (
          <video
            ref={videoRef}
            data-testid="video-player-file"
            src={videoSrc || undefined}
            className="max-h-full max-w-full object-contain"
            playsInline
            preload="metadata"
            onPlay={handlePlay}
            onPause={handlePause}
            onTimeUpdate={handleTimeUpdate}
            onSeeked={handleSeeked}
            onLoadedMetadata={handleLoadedMetadata}
            onError={handleVideoError}
          />
        )}

        {videoError && !isLive && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/80 text-muted-foreground">
            <p className="text-sm font-medium text-red-400">
              {t('video.panel.loadError')}
            </p>
            <p className="mt-1 text-xs text-foreground-subtle max-w-sm text-center">
              {videoError}
            </p>
            <p className="mt-2 text-xs text-foreground-subtle max-w-xs text-center truncate">
              {videoPath}
            </p>
          </div>
        )}

        {/* Play/Speed controls with skip buttons - centered, show on hover */}
        <div className="absolute bottom-10 left-1/2 -translate-x-1/2 flex items-center gap-1 bg-black/50 rounded-lg px-2 py-2 z-10 opacity-0 group-hover/video:opacity-100 transition-opacity">
          <Button
            size="icon"
            variant="ghost"
            onClick={() => {
              if (videoRef.current)
                videoRef.current.currentTime = Math.max(
                  0,
                  videoRef.current.currentTime - 15
                )
            }}
            className="h-8 w-8 text-white hover:bg-white/20 shrink-0"
            title={t('video.controls.back15')}
          >
            <ChevronsLeft className="h-4 w-4" />
          </Button>

          <Button
            size="icon"
            variant="ghost"
            onClick={() => {
              if (videoRef.current)
                videoRef.current.currentTime = Math.max(
                  0,
                  videoRef.current.currentTime - 1
                )
            }}
            className="h-8 w-8 text-white hover:bg-white/20 shrink-0"
            title={t('video.controls.back1')}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>

          <Button
            size="icon"
            variant="ghost"
            onClick={togglePlayPause}
            className="h-8 w-8 text-white hover:bg-white/20 shrink-0"
          >
            {isPlaying ? (
              <Pause className="h-4 w-4" />
            ) : (
              <Play className="h-4 w-4" />
            )}
          </Button>

          <Button
            size="icon"
            variant="ghost"
            onClick={() => {
              if (videoRef.current)
                videoRef.current.currentTime = Math.min(
                  videoRef.current.duration,
                  videoRef.current.currentTime + 1
                )
            }}
            className="h-8 w-8 text-white hover:bg-white/20 shrink-0"
            title={t('video.controls.forward1')}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>

          <Button
            size="icon"
            variant="ghost"
            onClick={() => {
              if (videoRef.current)
                videoRef.current.currentTime = Math.min(
                  videoRef.current.duration,
                  videoRef.current.currentTime + 15
                )
            }}
            className="h-8 w-8 text-white hover:bg-white/20 shrink-0"
            title={t('video.controls.forward15')}
          >
            <ChevronsRight className="h-4 w-4" />
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                className="h-8 text-xs font-mono text-white hover:bg-white/20 px-2 min-w-12 shrink-0"
              >
                {playbackSpeed}x
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="center" className="min-w-16">
              {[0.25, 0.5, 1, 1.5, 2].map(speed => (
                <DropdownMenuItem
                  key={speed}
                  onClick={() => setPlaybackSpeed(speed)}
                  className="justify-center font-mono text-xs"
                >
                  {speed}x
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {/* Progress bar - full width at bottom, show on hover */}
        <div className="absolute bottom-0 left-0 right-0 z-10 px-3 pb-2 pt-4 bg-gradient-to-t from-black/60 to-transparent opacity-0 group-hover/video:opacity-100 transition-opacity">
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono text-white/70 shrink-0">
              {formatDurationDisplay(
                presentationTimeOfFrame(frameIndex, currentFrame)
              )}
            </span>

            <div
              ref={progressRef}
              className="group/bar relative flex-1 h-1 bg-panel-active rounded-full cursor-pointer hover:h-2 transition-all"
              onClick={handleProgressClick}
            >
              <div
                className="absolute inset-y-0 left-0 bg-white rounded-full"
                style={{
                  width: `${totalFrames > 1 ? (currentFrame / (totalFrames - 1)) * 100 : 0}%`,
                }}
              />
            </div>

            <span className="text-xs font-mono text-white/70 shrink-0">
              {formatDurationDisplay(duration)}
            </span>
          </div>
        </div>
      </div>

      <VideoTrimDialog open={trimDialogOpen} onOpenChange={setTrimDialogOpen} />
    </>
  )
}
