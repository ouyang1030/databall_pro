import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Stage, Layer, Circle, Group, Text, Image as KImage } from 'react-konva'
import type Konva from 'konva'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { commands, type FieldCalibration } from '@/lib/bindings'
import { logger } from '@/lib/logger'
import { cn } from '@/lib/utils'
import { useCalibrationStore } from '@/shared/stores/calibrationStore'

import { FIELD_REFERENCES } from '../utils/fieldReferences'
import { PitchSchematic } from './PitchSchematic'

interface NPointCalibrationDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  videoId: string
  videoEl: HTMLVideoElement | null
  /** The clip's TRUE source resolution — the space the calibration homography
   *  lives in. The element may be playing a ~1080p proxy of a 4K clip, so its
   *  `videoWidth/Height` is NOT the source size; deriving the scale from the
   *  element wrote proxy-space points into the calibration table. Falls back to
   *  the element's own size when the caller has not resolved it yet. */
  sourceDims?: { width: number; height: number } | null
  segmentIdx?: number
  onSaved?: (calibration: FieldCalibration) => void
}

// ─── Layout constants ───────────────────────────────────────────────────────

const VIDEO_W = 720
const VIDEO_H = 405 // 16:9
const SCHEMATIC_W = 300

const MIN_POINTS = 4

function snapshotVideoFrame(
  video: HTMLVideoElement | null
): HTMLCanvasElement | null {
  if (
    !video ||
    video.readyState < 2 ||
    !video.videoWidth ||
    !video.videoHeight
  ) {
    return null
  }
  const canvas = document.createElement('canvas')
  canvas.width = video.videoWidth
  canvas.height = video.videoHeight
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
  return canvas
}

// ─── Component ──────────────────────────────────────────────────────────────

/**
 * LiveTagPro / Hudl-style dense reference-point calibration.
 *
 * Workflow:
 *   1. User clicks a yellow dot on the left "pitch diagram" — that primes
 *      a reference point in field-meter coordinates.
 *   2. User clicks anywhere on the right "video frame" — the click's pixel
 *      coordinates are registered as the correspondence for the primed
 *      reference, which becomes "placed" (green dot on both panels).
 *   3. Repeat until ≥ 4 correspondences are placed. The DLT-LSQ solver on
 *      the Rust side handles 4-30 correspondences uniformly.
 *
 * Placed markers are clickable to remove (so a misclick can be redone).
 * The dialog SVDs the points server-side; client-side only validates count.
 */
export function NPointCalibrationDialog({
  open,
  onOpenChange,
  projectId,
  videoId,
  videoEl,
  sourceDims,
  onSaved,
}: NPointCalibrationDialogProps) {
  const { t } = useTranslation()

  // refId → pixelXy in SOURCE pixels (`sourceDims`, NOT the element's size —
  // see the prop's doc comment).
  const [placed, setPlaced] = useState<Map<string, [number, number]>>(new Map())
  const [armedRefId, setArmedRefId] = useState<string | null>(null)
  const [frameImage, setFrameImage] = useState<HTMLCanvasElement | null>(null)
  const [saving, setSaving] = useState(false)
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const lastSavedRef = useRef<FieldCalibration | null>(null)

  // Scale source-pixel → video-canvas px so we can render markers atop the
  // frame. `sourceDims` is the clip's real resolution; the element's own size
  // is only a fallback for callers that have not probed it (and is wrong by the
  // proxy ratio on 4K clips). Either may be 0/null at first open if the dialog
  // mounted before metadata loaded.
  const sourceWidth = sourceDims?.width || videoEl?.videoWidth || 0
  const sourceHeight = sourceDims?.height || videoEl?.videoHeight || 0
  const scaleX = sourceWidth ? VIDEO_W / sourceWidth : 1
  const scaleY = sourceHeight ? VIDEO_H / sourceHeight : 1

  // Capture / re-capture the current video frame as the canvas backdrop.
  useEffect(() => {
    if (!open) return
    setVerifyMessage(null)
    setSaveError(null)

    const tryCapture = () => {
      const snap = snapshotVideoFrame(videoEl)
      if (snap) setFrameImage(snap)
      return snap !== null
    }
    if (tryCapture()) return
    setFrameImage(null)
    if (!videoEl) return

    const onReady = () => {
      tryCapture()
    }
    videoEl.addEventListener('loadeddata', onReady)
    videoEl.addEventListener('seeked', onReady)
    videoEl.addEventListener('canplay', onReady)
    return () => {
      videoEl.removeEventListener('loadeddata', onReady)
      videoEl.removeEventListener('seeked', onReady)
      videoEl.removeEventListener('canplay', onReady)
    }
  }, [open, videoEl])

  // Reset working state on close so the next open starts fresh (or seeds
  // a future "load existing calibration" path).
  useEffect(() => {
    if (!open) {
      setPlaced(new Map())
      setArmedRefId(null)
    }
  }, [open])

  const placedCount = placed.size
  const enoughPoints = placedCount >= MIN_POINTS

  const handleSchematicClick = (refId: string) => {
    // Click-to-toggle: clicking the armed dot disarms; clicking a placed
    // dot removes the correspondence; clicking a fresh dot arms it.
    if (placed.has(refId)) {
      setPlaced(prev => {
        const next = new Map(prev)
        next.delete(refId)
        return next
      })
      if (armedRefId === refId) setArmedRefId(null)
      return
    }
    setArmedRefId(prev => (prev === refId ? null : refId))
  }

  const handleVideoClick = (
    e: Konva.KonvaEventObject<MouseEvent | TouchEvent>
  ) => {
    if (!armedRefId || !sourceWidth || !sourceHeight) return
    const stage = e.target.getStage()
    const pointer = stage?.getPointerPosition()
    if (!pointer) return
    // Canvas px → source px so the H matrix matches the calibration coord
    // system every other piece of code reasons in.
    const sourcePx: [number, number] = [pointer.x / scaleX, pointer.y / scaleY]
    setPlaced(prev => {
      const next = new Map(prev)
      next.set(armedRefId, sourcePx)
      return next
    })
    // Auto-disarm so the next reference must be picked deliberately —
    // prevents a stray double-click from doubling up on the same ref.
    setArmedRefId(null)
  }

  const handleVideoMarkerClick = (refId: string) => {
    // Remove this correspondence; re-arm in case the user wants to redo it.
    setPlaced(prev => {
      const next = new Map(prev)
      next.delete(refId)
      return next
    })
    setArmedRefId(refId)
  }

  const handleReset = () => {
    setPlaced(new Map())
    setArmedRefId(null)
  }

  const onSaveClick = async () => {
    if (!enoughPoints) return
    setSaving(true)
    setSaveError(null)
    try {
      const correspondences = Array.from(placed.entries()).map(
        ([refId, pixelXy]) => {
          const ref = FIELD_REFERENCES.find(r => r.id === refId)
          if (!ref) {
            throw new Error(`unknown reference id: ${refId}`)
          }
          return { pixelXy, fieldXy: ref.field }
        }
      )
      // Anchor the manual calibration as a keyframe at the current playhead, so
      // it joins the moving-camera interpolation set (same basis as Auto map).
      const timeMs = Math.max(0, Math.round((videoEl?.currentTime ?? 0) * 1000))
      const result = await commands.saveCalibrationFromCorrespondences(
        projectId,
        videoId,
        timeMs,
        correspondences,
        null
      )
      if (result.status !== 'ok') {
        throw new Error(result.error.message)
      }
      const saved = result.data
      lastSavedRef.current = saved
      // A keyframe was written: the keyframe list and overlay caches refetch.
      useCalibrationStore.getState().bumpCalibrationEpoch()
      onSaved?.(saved)
      // Lightweight verify: project the placed pixels through the saved H
      // and surface a quick pass/fail count. Reuses the existing verify
      // endpoint by feeding a fake bbox per correspondence.
      const fakeDetections = correspondences.map(c => ({
        x: c.pixelXy[0] - 10,
        y: c.pixelXy[1] - 40,
        width: 20,
        height: 40,
      }))
      const verifyResult = await commands.verifyCalibrationWithFrame(
        saved.id,
        fakeDetections
      )
      if (verifyResult.status === 'ok') {
        setVerifyMessage(
          verifyResult.data.passed
            ? t('calibration.verifyPassed', {
                inside: verifyResult.data.inside,
                total: verifyResult.data.total,
              })
            : t('calibration.verifyFailed', {
                inside: verifyResult.data.inside,
                total: verifyResult.data.total,
              })
        )
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.error('N-point calibration save failed', { error: message })
      setSaveError(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="!w-[min(1120px,96vw)] !max-w-none">
        <DialogHeader>
          <DialogTitle>{t('calibration.npoint.title')}</DialogTitle>
          <DialogDescription>
            {t('calibration.npoint.instructions')}
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-row gap-4">
          {/* ── Schematic panel ──────────────────────────────────────── */}
          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {t('calibration.npoint.schematicTitle')}
            </span>
            <div className="rounded-md border bg-emerald-950/40">
              <PitchSchematic
                width={SCHEMATIC_W}
                placedIds={new Set(placed.keys())}
                armedRefId={armedRefId}
                onPick={handleSchematicClick}
              />
            </div>
            <p className="max-w-[300px] text-[11px] leading-snug text-muted-foreground">
              {armedRefId
                ? t('calibration.npoint.armedHint')
                : enoughPoints
                  ? t('calibration.npoint.removeHint')
                  : t('calibration.npoint.unarmedHint')}
            </p>
          </div>

          {/* ── Video panel ──────────────────────────────────────────── */}
          <div className="flex flex-1 flex-col gap-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">
                {t('calibration.npoint.videoTitle')}
              </span>
            </div>
            <div className="overflow-hidden rounded-md border bg-black">
              <VideoCanvas
                frameImage={frameImage}
                placed={placed}
                scaleX={scaleX}
                scaleY={scaleY}
                armed={!!armedRefId}
                onVideoClick={handleVideoClick}
                onMarkerClick={handleVideoMarkerClick}
              />
            </div>
            {!frameImage && (
              <p className="text-xs text-amber-600">
                {t('calibration.waitingForFrame')}
              </p>
            )}
          </div>
        </div>

        {/* ── Status row ─────────────────────────────────────────────── */}
        <div className="flex items-center justify-between text-sm">
          <span
            className={cn(
              'font-medium',
              enoughPoints ? 'text-emerald-600' : 'text-amber-600'
            )}
          >
            {t('calibration.npoint.placed')}: {placedCount} / {MIN_POINTS}+
          </span>
          <div className="flex items-center gap-3">
            {verifyMessage && (
              <span className="text-muted-foreground">{verifyMessage}</span>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={handleReset}
              disabled={placedCount === 0}
            >
              {t('calibration.npoint.resetAll')}
            </Button>
          </div>
        </div>

        {saveError && <p className="text-sm text-destructive">{saveError}</p>}

        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            {t('common.cancel')}
          </Button>
          <Button onClick={onSaveClick} disabled={!enoughPoints || saving}>
            {saving ? t('calibration.saving') : t('calibration.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ─── Video panel ────────────────────────────────────────────────────────────

function VideoCanvas({
  frameImage,
  placed,
  scaleX,
  scaleY,
  armed,
  onVideoClick,
  onMarkerClick,
}: {
  frameImage: HTMLCanvasElement | null
  placed: Map<string, [number, number]>
  scaleX: number
  scaleY: number
  armed: boolean
  onVideoClick: (e: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => void
  onMarkerClick: (refId: string) => void
}) {
  return (
    <Stage
      width={VIDEO_W}
      height={VIDEO_H}
      onClick={onVideoClick}
      onTap={onVideoClick}
      style={{ cursor: armed ? 'crosshair' : 'default' }}
    >
      <Layer listening={false}>
        {frameImage ? (
          <KImage image={frameImage} width={VIDEO_W} height={VIDEO_H} />
        ) : null}
      </Layer>
      <Layer>
        {Array.from(placed.entries()).map(([refId, [sx, sy]]) => {
          const cx = sx * scaleX
          const cy = sy * scaleY
          return (
            <Group
              key={refId}
              x={cx}
              y={cy}
              onClick={e => {
                e.cancelBubble = true
                onMarkerClick(refId)
              }}
              onTap={e => {
                e.cancelBubble = true
                onMarkerClick(refId)
              }}
            >
              <Circle radius={7} fill="rgba(34,197,94,0.85)" stroke="#000" />
              <Text
                text={shortLabel(refId)}
                fontSize={9}
                fontStyle="bold"
                fill="#000"
                offsetX={shortLabel(refId).length * 2.6}
                offsetY={4}
              />
            </Group>
          )
        })}
      </Layer>
    </Stage>
  )
}

/** Compact id → 2-letter label so video markers stay readable when ≥10
 *  correspondences are placed close together. */
function shortLabel(id: string): string {
  return id
    .split('-')
    .map(part => part[0]?.toUpperCase() ?? '')
    .join('')
    .slice(0, 3)
}
