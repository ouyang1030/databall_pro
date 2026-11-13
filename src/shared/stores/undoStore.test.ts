import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useUndoStore } from './undoStore'
import type { Command } from './undoStore'
import { useProjectStore } from './projectStore'
import type { Project } from '@/lib/bindings'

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
  it('rejects repeated Undo while its mutation is still running', async () => {
    let finish!: () => void
    const command = createCommand('slow')
    command.undo = vi.fn(
      () =>
        new Promise<void>(resolve => {
          finish = resolve
        })
    )
    useUndoStore.getState().pushCommand(command)
    const first = useUndoStore.getState().undo()
    await useUndoStore.getState().undo()
    expect(command.undo).toHaveBeenCalledTimes(1)
    finish()
    await first
    expect(useUndoStore.getState().future).toEqual([command])
  })

  it('does not restore history cleared during an in-flight Undo', async () => {
    let finish!: () => void
    const command = createCommand('old-project')
    command.undo = () =>
      new Promise<void>(resolve => {
        finish = resolve
      })
    useUndoStore.getState().pushCommand(command)
    const undoing = useUndoStore.getState().undo()
    useUndoStore.getState().clear()
    finish()
    await undoing
    expect(useUndoStore.getState().past).toEqual([])
    expect(useUndoStore.getState().future).toEqual([])
    expect(useUndoStore.getState().isExecuting).toBe(false)
  })
  it('does not carry history into another project', async () => {
    const open = (dir: string) =>
      useProjectStore
        .getState()
        .setCurrentProject({ id: dir, projectDir: dir } as Project)
    open('/a')
    const madeInA = createCommand('made-in-a')
    useUndoStore.getState().pushCommand(madeInA)

    // The same project again (a metadata edit) keeps its history.
    open('/a')
    await useUndoStore.getState().undo()
    expect(madeInA.undo).toHaveBeenCalledTimes(1)
    await useUndoStore.getState().redo()
    expect(useUndoStore.getState().past).toEqual([madeInA])

    // In another project the command can only fail; it is dropped unrun.
    open('/b')
    await useUndoStore.getState().undo()
    expect(madeInA.undo).toHaveBeenCalledTimes(1)
    expect(useUndoStore.getState().past).toEqual([])
    expect(useUndoStore.getState().canUndo).toBe(false)

    // And a command made in /b is not stacked on top of /a's.
    open('/a')
    useUndoStore.getState().pushCommand(madeInA)
    open('/b')
    const madeInB = createCommand('made-in-b')
    useUndoStore.getState().pushCommand(madeInB)
    expect(useUndoStore.getState().past).toEqual([madeInB])
  })

  it('moves the undone command to future while retaining a concurrently added command', async () => {
    let finish!: () => void
    const command = createCommand('slow')
    command.undo = vi.fn(
      () =>
        new Promise<void>(resolve => {
          finish = resolve
        })
    )
    useUndoStore.getState().pushCommand(command)
    const undoing = useUndoStore.getState().undo()
    const added = createCommand('added')
    useUndoStore.getState().pushCommand(added)
    finish()
    await undoing
    expect(useUndoStore.getState().past).toEqual([added])
    expect(useUndoStore.getState().future).toEqual([command])
    await useUndoStore.getState().undo()
    expect(added.undo).toHaveBeenCalledTimes(1)
    expect(command.undo).toHaveBeenCalledTimes(1)
  })

  it('records a completed Redo alongside a concurrent new command', async () => {
    let finish!: () => void
    const command = createCommand('slow')
    useUndoStore.getState().pushCommand(command)
    await useUndoStore.getState().undo()
    command.execute = () =>
      new Promise<void>(resolve => {
        finish = resolve
      })
    const redoing = useUndoStore.getState().redo()
    const added = createCommand('added')
    useUndoStore.getState().pushCommand(added)
    finish()
    await redoing
    expect(useUndoStore.getState().past).toEqual([added, command])
    expect(useUndoStore.getState().future).toEqual([])
    expect(useUndoStore.getState().canRedo).toBe(false)
  })
})
