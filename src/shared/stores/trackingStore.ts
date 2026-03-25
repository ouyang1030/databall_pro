import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { commands, type TrackingFrame, type GapInterval } from '@/shared/types'
import { useProjectStore } from './projectStore'
import { getInterpolatedFrame } from '@/features/sync/utils/interpolation'

interface TrackingState {
  isImporting: boolean
  isLoading: boolean
  error: string | null

  // Data Cache
  frames: TrackingFrame[]
  gaps: GapInterval[]
  hasData: boolean

  // Sync State
  syncOffset: number // ms (Data Time = Video Time + syncOffset)
  driftRate: number // default 1.0

  // Actions
  importTrackingData: (filePath: string) => Promise<void>
  loadFullTrackingData: () => Promise<void>
  loadGaps: () => Promise<void>
  saveSyncParams: () => Promise<void>
  alignToCurrentVideoTime: (
    videoTimestamp: number,
    targetDataTimestamp?: number
  ) => void
  setSyncOffset: (offset: number) => void
  setDriftRate: (rate: number) => void
  getFrameAtTime: (videoTimestamp: number) => TrackingFrame | null
  reset: () => void
  initFromProject: (project: {
    syncOffsetMs: number
    driftRate: number
  }) => void
}

export const useTrackingStore = create<TrackingState>()(
  devtools(
    (set, get) => ({
      isImporting: false,
      isLoading: false,
      error: null,
      frames: [],
      gaps: [],
      hasData: false,
      syncOffset: 0,
      driftRate: 1.0,

      reset: () => {
        set({
          isImporting: false,
          isLoading: false,
          error: null,
          frames: [],
          gaps: [],
          hasData: false,
          syncOffset: 0,
          driftRate: 1.0,
        })
      },

      importTrackingData: async (filePath: string) => {
        const project = useProjectStore.getState().currentProject
        if (!project) {
          set({ error: 'No project open' })
          return
        }

        set({ isImporting: true, error: null })
        try {
          await commands.importTrackingCsv(project, filePath)
          set({ isImporting: false, hasData: true })
          // Automatically load data after import
          get().loadFullTrackingData()
        } catch (error) {
          console.error('Failed to import tracking data:', error)
          set({ isImporting: false, error: String(error) })
        }
      },

      loadGaps: async () => {
        const project = useProjectStore.getState().currentProject
        if (!project) return
        try {
          const result = await commands.detectDataGaps(project.id)
          if (result.status === 'ok') {
            set({ gaps: result.data })
          }
        } catch (e) {
          console.error('Failed to load gaps', e)
        }
      },

      saveSyncParams: async () => {
        const { syncOffset, driftRate } = get()
        const project = useProjectStore.getState().currentProject
        if (!project) return

        try {
          const offsetMs = Math.round(syncOffset * 1000)
          const result = await commands.updateProjectSyncOffset(
            project.projectDir,
            offsetMs,
            driftRate
          )

          if (result.status === 'ok') {
            // Update project store with new metadata
            useProjectStore.getState().setCurrentProject(result.data)
          }

          console.log(
            'Saved sync params: offset=%dms, drift=%f',
            offsetMs,
            driftRate
          )
        } catch (error) {
          console.error('Failed to save sync params:', error)
        }
      },

      initFromProject: (project: {
        syncOffsetMs: number
        driftRate: number
      }) => {
        set({
          syncOffset:
            project.syncOffsetMs !== undefined
              ? project.syncOffsetMs / 1000.0
              : 0,
          driftRate: project.driftRate ?? 1.0,
        })
      },

      loadFullTrackingData: async () => {
        const project = useProjectStore.getState().currentProject
        if (!project) return

        set({ isLoading: true, error: null })
        try {
          // Sync offset initialization is now handled explicitly via initFromProject
          // to avoid overwriting user changes during re-imports or data updates.

          // Trigger gap loading sequentially to avoid DB contention
          await get().loadGaps()

          const result = await commands.loadTrackingData(project.id)

          if (result.status === 'error') {
            throw new Error(
              typeof result.error === 'string'
                ? result.error
                : JSON.stringify(result.error)
            )
          }

          const frames = result.data
          // Sort frames just in case, though backend does it
          frames.sort(
            (a: TrackingFrame, b: TrackingFrame) => a.timestamp - b.timestamp
          )

          set({
            frames,
            hasData: frames.length > 0,
            isLoading: false,
          })
        } catch (error) {
          console.error('Failed to load tracking data:', error)
          set({ isLoading: false, error: String(error) })
        }
      },

      setSyncOffset: offset => set({ syncOffset: offset }),
      setDriftRate: rate => set({ driftRate: rate }),

      getFrameAtTime: (videoTimestamp: number) => {
        const { frames, syncOffset, driftRate } = get()
        if (frames.length === 0) return null

        // Apply Sync Formula: T_data = (T_video * Drift) + Offset
        // syncOffset is in seconds
        const targetTime = videoTimestamp * driftRate + syncOffset

        // Use smoothing by default with user-recommended settings
        return getInterpolatedFrame(frames, targetTime, {
          smoothing: true,
          playerWindow: 0.2, // 200ms
          ballWindow: 0.3, // 300ms
        })
      },

      alignToCurrentVideoTime: (
        videoTimestamp: number,
        targetDataTimestamp?: number
      ) => {
        const { frames, saveSyncParams } = get()
        if (frames.length === 0) return

        let dataTime = targetDataTimestamp

        // Default to first frame if no specific target provided (Scene A)
        if (dataTime === undefined) {
          const firstFrame = frames[0]
          if (!firstFrame) return
          dataTime = firstFrame.timestamp
        }

        // T_data = T_video + Offset  =>  Offset = T_data - T_video

        const drift = get().driftRate
        const newOffset = dataTime - videoTimestamp * drift

        set({ syncOffset: newOffset })
        saveSyncParams()

        console.log(
          `Aligned video=${videoTimestamp.toFixed(3)} to data=${dataTime.toFixed(3)}. New Offset=${newOffset.toFixed(3)}`
        )
      },

      resetError: () => set({ error: null }),
    }),
    { name: 'tracking-store' }
  )
)
