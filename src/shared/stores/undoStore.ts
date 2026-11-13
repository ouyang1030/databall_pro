import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { useAnnotationRetagStore } from './annotationRetagStore'
import { useProjectStore } from './projectStore'
import { logger } from '@/lib/logger'

let historyEpoch = 0
/** The project the history was made in. */
let historyProjectEpoch: number | null = null

export interface Command {
  id: string
  description: string
  execute: () => Promise<void>
  undo: () => Promise<void>
}

interface UndoState {
  past: Command[]
  future: Command[]
  canUndo: boolean
  canRedo: boolean
  isExecuting: boolean
}

interface UndoActions {
  pushCommand: (command: Command) => void
  undo: () => Promise<void>
  redo: () => Promise<void>
  clear: () => void
}

export const useUndoStore = create<UndoState & UndoActions>()(
  devtools(
    (set, get) => {
      // Commands close over the project they were made in: its folder and the
      // ids of its annotations. In another project they can only fail, and a
      // failed undo stays on top of the stack, so the history ends with the
      // project. Checked on use rather than subscribed to, so this store does
      // nothing at import time.
      const leaveOtherProjectsHistory = () => {
        const projectEpoch = useProjectStore.getState().projectEpoch
        if (historyProjectEpoch !== projectEpoch) {
          if (historyProjectEpoch !== null) get().clear()
          historyProjectEpoch = projectEpoch
        }
      }
      return {
        past: [],
        future: [],
        canUndo: false,
        canRedo: false,
        isExecuting: false,

        pushCommand: command => {
          leaveOtherProjectsHistory()
          set(state => {
            const past = [...state.past, command]
            // Cap undo history to prevent unbounded memory growth
            if (past.length > 50) past.splice(0, past.length - 50)
            return {
              past,
              future: [],
              canUndo: true,
              canRedo: false,
            }
          })
          logger.debug('Command pushed to undo stack', {
            id: command.id,
            desc: command.description,
          })
        },

        undo: async () => {
          if (get().isExecuting || useAnnotationRetagStore.getState().session)
            return
          leaveOtherProjectsHistory()
          const { past } = get()
          const epoch = historyEpoch
          if (past.length === 0) return

          const command = past[past.length - 1]
          if (!command) return

          set({ isExecuting: true })
          try {
            logger.info('Undoing command', {
              id: command.id,
              desc: command.description,
            })
            await command.undo()
            if (historyEpoch !== epoch) return
            set(state => {
              const newPast = state.past.filter(item => item !== command)
              return {
                past: newPast,
                future: [command, ...state.future],
                canUndo: newPast.length > 0,
                canRedo: true,
              }
            })
          } catch (error) {
            logger.error('Failed to undo command', { error, command })
          } finally {
            set({ isExecuting: false })
          }
        },

        redo: async () => {
          if (get().isExecuting || useAnnotationRetagStore.getState().session)
            return
          leaveOtherProjectsHistory()
          const { future } = get()
          const epoch = historyEpoch
          if (future.length === 0) return

          const command = future[0]
          if (!command) return

          set({ isExecuting: true })
          try {
            logger.info('Redoing command', {
              id: command.id,
              desc: command.description,
            })
            await command.execute()
            if (historyEpoch !== epoch) return
            set(state => {
              const newFuture = state.future.filter(item => item !== command)
              return {
                past: [...state.past, command].slice(-50),
                future: newFuture,
                canUndo: true,
                canRedo: newFuture.length > 0,
              }
            })
          } catch (error) {
            logger.error('Failed to redo command', { error, command })
          } finally {
            set({ isExecuting: false })
          }
        },

        clear: () => {
          historyEpoch++
          set({ past: [], future: [], canUndo: false, canRedo: false })
        },
      }
    },
    { name: 'undo-store' }
  )
)
