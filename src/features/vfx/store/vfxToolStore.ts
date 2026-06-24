import { create } from 'zustand'
import { devtools } from 'zustand/middleware'

interface VfxToolState {
  showBoxes: boolean
  showHalo: boolean
  showSpotlight: boolean
  showBallTrail: boolean
  showDistanceLine: boolean
  showFieldLines: boolean
}

interface VfxToolActions {
  toggleBoxes: () => void
  toggleHalo: () => void
  toggleSpotlight: () => void
  toggleBallTrail: () => void
  toggleDistanceLine: () => void
  toggleFieldLines: () => void
}

const initialState: VfxToolState = {
  showBoxes: false,
  showHalo: false,
  showSpotlight: false,
  showBallTrail: false,
  showDistanceLine: false,
  // Default on — this is the visual confirmation that calibration worked.
  // Turning it off is opt-in (e.g. when the user wants a clean export).
  showFieldLines: true,
}

export const useVfxToolStore = create<VfxToolState & VfxToolActions>()(
  devtools(
    set => ({
      ...initialState,
      toggleBoxes: () => set(s => ({ showBoxes: !s.showBoxes })),
      toggleHalo: () => set(s => ({ showHalo: !s.showHalo })),
      toggleSpotlight: () => set(s => ({ showSpotlight: !s.showSpotlight })),
      toggleBallTrail: () => set(s => ({ showBallTrail: !s.showBallTrail })),
      toggleDistanceLine: () =>
        set(s => ({ showDistanceLine: !s.showDistanceLine })),
      toggleFieldLines: () => set(s => ({ showFieldLines: !s.showFieldLines })),
    }),
    { name: 'vfxToolStore' }
  )
)
