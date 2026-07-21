import { create } from 'zustand'
import { devtools } from 'zustand/middleware'

interface VfxToolState {
  showBoxes: boolean
  showDistanceLine: boolean
  showFieldLines: boolean
}

interface VfxToolActions {
  toggleBoxes: () => void
  setShowBoxes: (value: boolean) => void
  toggleDistanceLine: () => void
  toggleFieldLines: () => void
}

const initialState: VfxToolState = {
  showBoxes: false,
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
      setShowBoxes: value => set({ showBoxes: value }),
      toggleDistanceLine: () =>
        set(s => ({ showDistanceLine: !s.showDistanceLine })),
      toggleFieldLines: () => set(s => ({ showFieldLines: !s.showFieldLines })),
    }),
    { name: 'vfxToolStore' }
  )
)
