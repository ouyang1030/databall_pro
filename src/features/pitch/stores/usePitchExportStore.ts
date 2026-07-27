import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'

export interface PitchExportState {
  beforeSec: number
  afterSec: number
  fps: number
  setBeforeSec: (sec: number) => void
  setAfterSec: (sec: number) => void
  setFps: (fps: number) => void
  setSettings: (settings: {
    beforeSec?: number
    afterSec?: number
    fps?: number
  }) => void
}

export const usePitchExportStore = create<PitchExportState>()(
  persist(
    set => ({
      beforeSec: 3.0,
      afterSec: 3.0,
      fps: 20,
      setBeforeSec: beforeSec =>
        set({ beforeSec: Math.max(0.5, Math.min(15, beforeSec)) }),
      setAfterSec: afterSec =>
        set({ afterSec: Math.max(0.5, Math.min(15, afterSec)) }),
      setFps: fps => set({ fps: Math.max(5, Math.min(30, fps)) }),
      setSettings: settings =>
        set(state => ({
          beforeSec:
            settings.beforeSec !== undefined
              ? Math.max(0.5, Math.min(15, settings.beforeSec))
              : state.beforeSec,
          afterSec:
            settings.afterSec !== undefined
              ? Math.max(0.5, Math.min(15, settings.afterSec))
              : state.afterSec,
          fps:
            settings.fps !== undefined
              ? Math.max(5, Math.min(30, settings.fps))
              : state.fps,
        })),
    }),
    {
      name: 'databallpro-pitch-export-settings',
      storage: createJSONStorage(() => localStorage),
      partialize: state => ({
        beforeSec: state.beforeSec,
        afterSec: state.afterSec,
        fps: state.fps,
      }),
    }
  )
)
