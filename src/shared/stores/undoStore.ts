import { create } from 'zustand'
import { devtools } from 'zustand/middleware'
import { logger } from '@/lib/logger'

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
}

interface UndoActions {
  pushCommand: (command: Command) => void
  undo: () => Promise<void>
  redo: () => Promise<void>
  clear: () => void
}

export const useUndoStore = create<UndoState & UndoActions>()(
  devtools(
    (set, get) => ({
      past: [],
      future: [],
      canUndo: false,
      canRedo: false,

      pushCommand: command => {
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
        const { past, future } = get()
        if (past.length === 0) return

        const command = past[past.length - 1]
        if (!command) return

        const newPast = past.slice(0, -1)

        try {
          logger.info('Undoing command', {
            id: command.id,
            desc: command.description,
          })
          await command.undo()
          set({
            past: newPast,
            future: [command, ...future],
            canUndo: newPast.length > 0,
            canRedo: true,
          })
        } catch (error) {
          logger.error('Failed to undo command', { error, command })
        }
      },

      redo: async () => {
        const { past, future } = get()
        if (future.length === 0) return

        const command = future[0]
        if (!command) return

        const newFuture = future.slice(1)

        try {
          logger.info('Redoing command', {
            id: command.id,
            desc: command.description,
          })
          await command.execute()
          set({
            past: [...past, command],
            future: newFuture,
            canUndo: true,
            canRedo: newFuture.length > 0,
          })
        } catch (error) {
          logger.error('Failed to redo command', { error, command })
        }
      },

      clear: () => {
        set({ past: [], future: [], canUndo: false, canRedo: false })
      },
    }),
    { name: 'undo-store' }
  )
)
