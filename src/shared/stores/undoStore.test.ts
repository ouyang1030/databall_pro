import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useUndoStore } from './undoStore'
import type { Command } from './undoStore'

describe('undoStore', () => {
  beforeEach(() => {
    useUndoStore.getState().clear()
  })

  const createCommand = (id: string): Command => ({
    id,
    description: `Command ${id}`,
    execute: vi.fn(),
    undo: vi.fn(),
  })

  it('pushes commands to stack', () => {
    const cmd1 = createCommand('1')
    useUndoStore.getState().pushCommand(cmd1)

    const state = useUndoStore.getState()
    expect(state.past).toHaveLength(1)
    expect(state.past[0]!.id).toBe('1')
    expect(state.canUndo).toBe(true)
    expect(state.canRedo).toBe(false)
  })

  it('undoes command', async () => {
    const cmd1 = createCommand('1')
    useUndoStore.getState().pushCommand(cmd1)

    await useUndoStore.getState().undo()

    const state = useUndoStore.getState()
    expect(state.past).toHaveLength(0)
    expect(state.future).toHaveLength(1)
    expect(state.future[0]!.id).toBe('1')
    expect(state.canUndo).toBe(false)
    expect(state.canRedo).toBe(true)
    expect(cmd1.undo).toHaveBeenCalled()
  })

  it('redoes command', async () => {
    const cmd1 = createCommand('1')
    useUndoStore.getState().pushCommand(cmd1)
    await useUndoStore.getState().undo()

    await useUndoStore.getState().redo()

    const state = useUndoStore.getState()
    expect(state.past).toHaveLength(1)
    expect(state.future).toHaveLength(0)
    expect(state.canUndo).toBe(true)
    expect(state.canRedo).toBe(false)
    expect(cmd1.execute).toHaveBeenCalled()
  })

  it('clears future stack when new command pushed', async () => {
    const cmd1 = createCommand('1')
    useUndoStore.getState().pushCommand(cmd1)
    await useUndoStore.getState().undo() // cmd1 in future

    const cmd2 = createCommand('2')
    useUndoStore.getState().pushCommand(cmd2)

    const state = useUndoStore.getState()
    expect(state.past).toHaveLength(1)
    expect(state.past[0]!.id).toBe('2') // Only cmd2 in past (if stack logic replaced? No, usually appends)
    // Wait, if I undo, cmd1 is in future. Past is empty.
    // If I push cmd2, cmd2 goes to past. Future cleared.
    // So past should be [cmd2].
    // If I didn't undo, past would be [cmd1, cmd2].

    // Let's verify standard behavior:
    // 1. Push C1. Past: [C1], Future: []
    // 2. Undo. Past: [], Future: [C1]
    // 3. Push C2. Past: [C2], Future: []

    expect(state.future).toHaveLength(0)
  })
})
