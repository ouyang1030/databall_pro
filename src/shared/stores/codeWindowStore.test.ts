import { describe, it, expect, beforeEach, vi } from 'vitest'
import { layoutOwnsArrowKeys, useCodeWindowStore } from './codeWindowStore'
import type { CodeButton, CodeWindowLayout } from '@/lib/bindings'
import { commands } from '@/lib/bindings'
import { useProjectStore } from './projectStore'
import type { Project } from '@/lib/bindings'

vi.mock('@/lib/bindings', () => ({
  commands: {
    loadCodeWindowLayout: vi.fn(),
    saveCodeWindowLayout: vi.fn(),
  },
}))

function makeButton(
  id: string,
  overrides: Partial<CodeButton> = {}
): CodeButton {
  return {
    id,
    label: id,
    color: '#ffffff',
    category: 'cat',
    subcategory: null,
    shortcut: null,
    buttonType: 'tag',
    x: 10,
    y: 10,
    width: 10,
    height: 5,
    ...overrides,
  } as CodeButton
}

function layoutWith(...buttons: CodeButton[]): CodeWindowLayout {
  return { version: '1.0', buttons } as CodeWindowLayout
}

function seed(layout: CodeWindowLayout) {
  useCodeWindowStore.setState({
    layout,
    past: [],
    future: [],
    gestureSnapshot: null,
    selectedButtonId: null,
    selectedButtonIds: [],
  })
}

describe('codeWindowStore async layout ownership', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useCodeWindowStore.getState().reset()
    useProjectStore.setState({
      currentProject: { id: 'p', projectDir: '/old' } as Project,
      projectEpoch: 0,
    })
  })

  it('keeps the new project layout when an old project load finishes late', async () => {
    let finish!: () => void
    const oldLayout = layoutWith(makeButton('old', { shortcut: 'o' }))
    const newLayout = layoutWith(makeButton('new', { shortcut: 'n' }))
    vi.mocked(commands.loadCodeWindowLayout).mockImplementationOnce(
      async () => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
        return { status: 'ok', data: oldLayout }
      }
    )
    const loading = useCodeWindowStore.getState().loadLayout('/old')
    useProjectStore
      .getState()
      .setCurrentProject({ id: 'p', projectDir: '/new' } as Project)
    vi.mocked(commands.loadCodeWindowLayout).mockResolvedValueOnce({
      status: 'ok',
      data: newLayout,
    })
    await useCodeWindowStore.getState().loadLayout('/new')
    finish()
    await loading
    expect(useCodeWindowStore.getState().layout).toEqual(newLayout)
    expect(useCodeWindowStore.getState().shortcuts.n?.id).toBe('new')
    expect(useCodeWindowStore.getState().shortcuts.o).toBeUndefined()
    expect(useCodeWindowStore.getState().isLoading).toBe(false)
  })

  it('does not overwrite local edits made during a pending refresh', async () => {
    const layout = layoutWith(makeButton('a'))
    seed(layout)
    let finish!: () => void
    vi.mocked(commands.loadCodeWindowLayout).mockImplementationOnce(
      async () => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
        return { status: 'ok', data: layout }
      }
    )
    const loading = useCodeWindowStore.getState().loadLayout('/old')
    useCodeWindowStore.getState().updateButton('a', { label: 'Edited' })
    finish()
    await loading
    expect(useCodeWindowStore.getState().layout?.buttons[0]?.label).toBe(
      'Edited'
    )
    expect(useCodeWindowStore.getState().isDirty).toBe(true)
  })

  it('reset invalidates even a load for a subsequently reopened identical project', async () => {
    let finish!: () => void
    vi.mocked(commands.loadCodeWindowLayout).mockImplementationOnce(
      async () => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
        return { status: 'ok', data: layoutWith(makeButton('old')) }
      }
    )
    const loading = useCodeWindowStore.getState().loadLayout('/old')
    useCodeWindowStore.getState().reset()
    finish()
    await loading
    expect(useCodeWindowStore.getState().layout).toBeNull()
    expect(useCodeWindowStore.getState().isLoading).toBe(false)
  })

  it('saves single-choice settings only for groups a qualifier button uses', async () => {
    seed({
      ...layoutWith(
        makeButton('won', {
          buttonType: 'qualifier',
          category: '',
          qualifierGroup: 'Outcome',
        })
      ),
      qualifierGroups: [
        { name: 'Outcome', single: true },
        { name: 'Renamed away', single: true },
      ],
    })
    useCodeWindowStore.setState({ isDirty: true })
    vi.mocked(commands.saveCodeWindowLayout).mockResolvedValueOnce({
      status: 'ok',
      data: null,
    })
    await useCodeWindowStore.getState().saveLayout('/project')
    expect(
      vi.mocked(commands.saveCodeWindowLayout).mock.calls[0]![1].qualifierGroups
    ).toEqual([{ name: 'Outcome', single: true }])
  })

  it('makes a group single choice for all its buttons in one undo step', () => {
    seed(layoutWith(makeButton('won')))
    const store = useCodeWindowStore.getState()
    store.setQualifierGroupSingle(' Outcome ', true)
    expect(useCodeWindowStore.getState().layout?.qualifierGroups).toEqual([
      { name: 'Outcome', single: true },
    ])
    store.setQualifierGroupSingle('Outcome', false)
    expect(useCodeWindowStore.getState().layout?.qualifierGroups).toEqual([])
    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.qualifierGroups).toEqual([
      { name: 'Outcome', single: true },
    ])
  })

  it('serializes saves and keeps edits dirty until their own version is durable', async () => {
    const firstLayout = layoutWith(makeButton('a'))
    seed(firstLayout)
    useCodeWindowStore.setState({ isDirty: true })

    let finishFirst!: () => void
    let finishSecond!: () => void
    vi.mocked(commands.saveCodeWindowLayout)
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finishFirst = () => resolve({ status: 'ok', data: null })
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finishSecond = () => resolve({ status: 'ok', data: null })
          })
      )

    const firstSave = useCodeWindowStore.getState().saveLayout('/old')
    useCodeWindowStore.getState().updateButton('a', { label: 'newer' })
    const secondLayout = useCodeWindowStore.getState().layout
    const secondSave = useCodeWindowStore.getState().saveLayout('/old')

    await vi.waitFor(() => {
      expect(commands.saveCodeWindowLayout).toHaveBeenCalledTimes(1)
    })
    finishFirst()
    await firstSave
    expect(useCodeWindowStore.getState().isDirty).toBe(true)

    await vi.waitFor(() => {
      expect(commands.saveCodeWindowLayout).toHaveBeenCalledTimes(2)
    })
    expect(vi.mocked(commands.saveCodeWindowLayout).mock.calls[0]?.[1]).toBe(
      firstLayout
    )
    expect(vi.mocked(commands.saveCodeWindowLayout).mock.calls[1]?.[1]).toBe(
      secondLayout
    )

    finishSecond()
    await secondSave
    expect(useCodeWindowStore.getState().isDirty).toBe(false)
  })
})

describe('codeWindowStore history', () => {
  beforeEach(() => {
    useCodeWindowStore.getState().reset()
  })

  it('undoes an added button', () => {
    seed(layoutWith(makeButton('a')))

    useCodeWindowStore.getState().addButton(makeButton('b'))
    expect(useCodeWindowStore.getState().layout?.buttons).toHaveLength(2)

    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.buttons).toHaveLength(1)
  })

  it('restores a deleted button with every property intact', () => {
    const original = makeButton('a', {
      label: 'Shot',
      color: '#ff0000',
      shortcut: 's',
      x: 42,
      width: 12,
    })
    seed(layoutWith(original, makeButton('b')))

    useCodeWindowStore.getState().deleteButton('a')
    expect(useCodeWindowStore.getState().layout?.buttons).toHaveLength(1)

    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.buttons).toContainEqual(
      original
    )
  })

  it('redoes an undone edit', () => {
    seed(layoutWith(makeButton('a')))

    useCodeWindowStore.getState().updateButton('a', { x: 50 })
    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.buttons[0]?.x).toBe(10)

    useCodeWindowStore.getState().redo()
    expect(useCodeWindowStore.getState().layout?.buttons[0]?.x).toBe(50)
  })

  it('drops the redo branch once a different edit lands', () => {
    seed(layoutWith(makeButton('a')))

    useCodeWindowStore.getState().updateButton('a', { x: 50 })
    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().future).toHaveLength(1)

    useCodeWindowStore.getState().updateButton('a', { y: 70 })
    expect(useCodeWindowStore.getState().future).toHaveLength(0)

    useCodeWindowStore.getState().redo()
    expect(useCodeWindowStore.getState().layout?.buttons[0]?.y).toBe(70)
  })

  it('undoes deleting a whole selection in one step', () => {
    seed(layoutWith(makeButton('a'), makeButton('b'), makeButton('c')))
    useCodeWindowStore.setState({ selectedButtonIds: ['a', 'b'] })

    useCodeWindowStore.getState().deleteSelectedButtons()
    expect(useCodeWindowStore.getState().layout?.buttons).toHaveLength(1)

    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.buttons).toHaveLength(3)
  })

  it('undoes a duplicate and a paste', () => {
    seed(layoutWith(makeButton('a')))
    useCodeWindowStore.setState({ selectedButtonIds: ['a'] })

    useCodeWindowStore.getState().duplicateButton('a')
    expect(useCodeWindowStore.getState().layout?.buttons).toHaveLength(2)
    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.buttons).toHaveLength(1)

    useCodeWindowStore.getState().copySelectedButtons()
    useCodeWindowStore.getState().pasteButtons()
    expect(useCodeWindowStore.getState().layout?.buttons).toHaveLength(2)
    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.buttons).toHaveLength(1)
  })

  it('collapses one gesture into a single undo step', () => {
    seed(layoutWith(makeButton('a')))
    const store = useCodeWindowStore.getState()

    store.beginGesture()
    for (let i = 1; i <= 20; i++) {
      useCodeWindowStore.getState().updateButton('a', { x: 10 + i })
    }
    useCodeWindowStore.getState().commitGesture()

    expect(useCodeWindowStore.getState().layout?.buttons[0]?.x).toBe(30)
    expect(useCodeWindowStore.getState().past).toHaveLength(1)

    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.buttons[0]?.x).toBe(10)
  })

  it('records nothing for a gesture that changed nothing', () => {
    seed(layoutWith(makeButton('a')))

    useCodeWindowStore.getState().beginGesture()
    useCodeWindowStore.getState().commitGesture()

    expect(useCodeWindowStore.getState().past).toHaveLength(0)
    expect(useCodeWindowStore.getState().gestureSnapshot).toBeNull()
  })

  it('undoing inside an open gesture abandons that gesture', () => {
    seed(layoutWith(makeButton('a')))

    useCodeWindowStore.getState().beginGesture()
    useCodeWindowStore.getState().updateButton('a', { x: 90 })
    useCodeWindowStore.getState().undo()

    expect(useCodeWindowStore.getState().layout?.buttons[0]?.x).toBe(10)
    expect(useCodeWindowStore.getState().gestureSnapshot).toBeNull()
    expect(useCodeWindowStore.getState().past).toHaveLength(0)
  })

  it('reopening a gesture after an undo keeps the rest of the drag atomic', () => {
    seed(layoutWith(makeButton('a')))

    // A drag in progress...
    useCodeWindowStore.getState().beginGesture()
    useCodeWindowStore.getState().updateButton('a', { x: 40 })
    // ...interrupted by undo, which abandons the gesture...
    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().gestureSnapshot).toBeNull()

    // ...and the pointer keeps moving. The component reopens the gesture, so
    // the remaining moves must still collapse into one step.
    useCodeWindowStore.getState().beginGesture()
    for (let i = 1; i <= 5; i++) {
      useCodeWindowStore.getState().updateButton('a', { x: 50 + i })
    }
    useCodeWindowStore.getState().commitGesture()

    expect(useCodeWindowStore.getState().past).toHaveLength(1)
    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.buttons[0]?.x).toBe(10)
  })

  it('caps the history depth', () => {
    seed(layoutWith(makeButton('a')))

    for (let i = 0; i < 60; i++) {
      useCodeWindowStore.getState().updateButton('a', { x: i })
    }

    expect(useCodeWindowStore.getState().past).toHaveLength(50)
  })

  it('keeps a template load as one undoable step and discards earlier history', () => {
    seed(layoutWith(makeButton('a')))
    useCodeWindowStore.getState().updateButton('a', { x: 20 })
    useCodeWindowStore.getState().updateButton('a', { x: 30 })

    const template = layoutWith(makeButton('t1'), makeButton('t2'))
    useCodeWindowStore.getState().setLayout(template)
    expect(useCodeWindowStore.getState().past).toHaveLength(1)

    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.buttons[0]?.id).toBe('a')
    expect(useCodeWindowStore.getState().layout?.buttons[0]?.x).toBe(30)

    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.buttons[0]?.x).toBe(30)
  })

  it('clears the history on reset', () => {
    seed(layoutWith(makeButton('a')))
    useCodeWindowStore.getState().updateButton('a', { x: 20 })
    expect(useCodeWindowStore.getState().past).toHaveLength(1)

    useCodeWindowStore.getState().reset()
    expect(useCodeWindowStore.getState().past).toHaveLength(0)
    expect(useCodeWindowStore.getState().future).toHaveLength(0)

    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout).toBeNull()
  })

  it('drops selected ids the restored layout no longer holds', () => {
    seed(layoutWith(makeButton('a'), makeButton('b')))
    useCodeWindowStore.getState().addButton(makeButton('c'))
    useCodeWindowStore.setState({
      selectedButtonId: 'c',
      selectedButtonIds: ['b', 'c'],
    })

    useCodeWindowStore.getState().undo()

    expect(useCodeWindowStore.getState().selectedButtonIds).toEqual(['b'])
    expect(useCodeWindowStore.getState().selectedButtonId).toBeNull()
  })

  it('remaps shortcuts after an undo', () => {
    seed(layoutWith(makeButton('a', { shortcut: 'q' })))
    useCodeWindowStore.getState().mapShortcuts()
    expect(useCodeWindowStore.getState().shortcuts.q).toBeDefined()

    useCodeWindowStore.getState().deleteButton('a')
    expect(useCodeWindowStore.getState().shortcuts.q).toBeUndefined()

    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().shortcuts.q).toBeDefined()
  })
})

describe('codeWindowStore arrow-key nudge', () => {
  beforeEach(() => {
    useCodeWindowStore.getState().reset()
  })

  const positions = () =>
    useCodeWindowStore
      .getState()
      .layout?.buttons.map(b => [b.id, b.x, b.y] as const)

  it('moves every selected button by the same step and leaves the rest', () => {
    seed(
      layoutWith(
        makeButton('a', { x: 10, y: 10 }),
        makeButton('b', { x: 30, y: 40 }),
        makeButton('c', { x: 50, y: 50 })
      )
    )
    useCodeWindowStore.setState({ selectedButtonIds: ['a', 'b'] })

    useCodeWindowStore.getState().nudgeSelectedButtons(0.25, -1)

    expect(positions()).toEqual([
      ['a', 10.25, 9],
      ['b', 30.25, 39],
      ['c', 50, 50],
    ])
    expect(useCodeWindowStore.getState().isDirty).toBe(true)
  })

  it('stops the selection as one block at the canvas edge', () => {
    seed(
      layoutWith(
        makeButton('a', { x: 0.5, y: 20 }),
        makeButton('b', { x: 20, y: 20 })
      )
    )
    useCodeWindowStore.setState({ selectedButtonIds: ['a', 'b'] })

    useCodeWindowStore.getState().nudgeSelectedButtons(-1, 0)

    // `a` reaches 0; `b` moves the same 0.5 so the gap between them holds.
    expect(positions()).toEqual([
      ['a', 0, 20],
      ['b', 19.5, 20],
    ])
  })

  it('records nothing when the selection is already against the edge', () => {
    seed(layoutWith(makeButton('a', { x: 90, width: 10 })))
    useCodeWindowStore.setState({ selectedButtonIds: ['a'] })

    useCodeWindowStore.getState().nudgeSelectedButtons(1, 0)

    expect(positions()).toEqual([['a', 90, 10]])
    expect(useCodeWindowStore.getState().past).toHaveLength(0)
    expect(useCodeWindowStore.getState().isDirty).toBe(false)
  })

  it('does nothing without a selection', () => {
    seed(layoutWith(makeButton('a')))

    useCodeWindowStore.getState().nudgeSelectedButtons(1, 1)

    expect(positions()).toEqual([['a', 10, 10]])
    expect(useCodeWindowStore.getState().past).toHaveLength(0)
  })

  it('undoes a held arrow key in one step', () => {
    seed(layoutWith(makeButton('a', { x: 10 })))
    useCodeWindowStore.setState({ selectedButtonIds: ['a'] })
    const { nudgeSelectedButtons } = useCodeWindowStore.getState()

    nudgeSelectedButtons(0.25, 0)
    nudgeSelectedButtons(0.25, 0, true)
    nudgeSelectedButtons(0.25, 0, true)
    expect(positions()).toEqual([['a', 10.75, 10]])
    expect(useCodeWindowStore.getState().past).toHaveLength(1)

    useCodeWindowStore.getState().undo()
    expect(positions()).toEqual([['a', 10, 10]])
  })

  it('gives each separate press its own undo step', () => {
    seed(layoutWith(makeButton('a', { x: 10 })))
    useCodeWindowStore.setState({ selectedButtonIds: ['a'] })

    useCodeWindowStore.getState().nudgeSelectedButtons(1, 0)
    useCodeWindowStore.getState().nudgeSelectedButtons(1, 0)
    useCodeWindowStore.getState().undo()

    expect(positions()).toEqual([['a', 11, 10]])
  })

  it('owns the arrow keys only in Edit mode with a selection', () => {
    seed(layoutWith(makeButton('a')))
    expect(layoutOwnsArrowKeys()).toBe(false)

    useCodeWindowStore.getState().setEditMode(true)
    expect(layoutOwnsArrowKeys()).toBe(false)

    useCodeWindowStore.getState().selectButton('a')
    expect(layoutOwnsArrowKeys()).toBe(true)

    useCodeWindowStore.getState().setEditMode(false)
    expect(layoutOwnsArrowKeys()).toBe(false)
  })
})

describe('codeWindowStore shortcut conflicts', () => {
  beforeEach(() => {
    useCodeWindowStore.getState().reset()
  })

  it('reports a key claimed by two buttons', () => {
    seed(
      layoutWith(
        makeButton('a', { shortcut: 'q' }),
        makeButton('b', { shortcut: 'q' })
      )
    )
    useCodeWindowStore.getState().mapShortcuts()

    expect(useCodeWindowStore.getState().duplicateShortcuts).toEqual(['q'])
    // The binding itself still resolves to the last button, as before.
    expect(useCodeWindowStore.getState().shortcuts.q?.id).toBe('b')
  })

  it('matches keys case-insensitively', () => {
    seed(
      layoutWith(
        makeButton('a', { shortcut: 'Q' }),
        makeButton('b', { shortcut: 'q' })
      )
    )
    useCodeWindowStore.getState().mapShortcuts()

    expect(useCodeWindowStore.getState().duplicateShortcuts).toEqual(['q'])
  })

  it('leaves distinct keys unreported', () => {
    seed(
      layoutWith(
        makeButton('a', { shortcut: 'q' }),
        makeButton('b', { shortcut: 'w' })
      )
    )
    useCodeWindowStore.getState().mapShortcuts()

    expect(useCodeWindowStore.getState().duplicateShortcuts).toEqual([])
  })

  it('ignores text headers, which never fire', () => {
    seed(
      layoutWith(
        makeButton('a', { shortcut: 'q' }),
        makeButton('b', { shortcut: 'q', buttonType: 'text' })
      )
    )
    useCodeWindowStore.getState().mapShortcuts()

    expect(useCodeWindowStore.getState().duplicateShortcuts).toEqual([])
    expect(useCodeWindowStore.getState().shortcuts.q?.id).toBe('a')
  })

  it('clears the report once the clash is resolved', () => {
    seed(
      layoutWith(
        makeButton('a', { shortcut: 'q' }),
        makeButton('b', { shortcut: 'q' })
      )
    )
    useCodeWindowStore.getState().mapShortcuts()
    expect(useCodeWindowStore.getState().duplicateShortcuts).toEqual(['q'])

    useCodeWindowStore.getState().updateButton('b', { shortcut: 'w' })
    expect(useCodeWindowStore.getState().duplicateShortcuts).toEqual([])
  })

  it('keeps the same array when the set of clashes is unchanged', () => {
    seed(
      layoutWith(
        makeButton('a', { shortcut: 'q' }),
        makeButton('b', { shortcut: 'q' })
      )
    )
    useCodeWindowStore.getState().mapShortcuts()
    const first = useCodeWindowStore.getState().duplicateShortcuts

    useCodeWindowStore.getState().mapShortcuts()

    // Identity matters: every CodeButton subscribes to this array.
    expect(useCodeWindowStore.getState().duplicateShortcuts).toBe(first)
  })

  it('reports a clash that arrives with a loaded layout', () => {
    useCodeWindowStore
      .getState()
      .setLayout(
        layoutWith(
          makeButton('a', { shortcut: 'k' }),
          makeButton('b', { shortcut: 'k' })
        )
      )

    expect(useCodeWindowStore.getState().duplicateShortcuts).toEqual(['k'])
  })
})

describe('codeWindowStore tag separator', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useCodeWindowStore.getState().reset()
    useProjectStore.setState({
      currentProject: { id: 'p', projectDir: '/p' } as Project,
      projectEpoch: 0,
    })
  })

  it('refuses to save a tag button containing the export separator', async () => {
    seed(layoutWith(makeButton('a', { label: 'Press; high' })))
    useCodeWindowStore.setState({ isDirty: true })

    await expect(
      useCodeWindowStore.getState().saveLayout('/p')
    ).rejects.toThrow('Button "Press; high" contains ";"')
    expect(commands.saveCodeWindowLayout).not.toHaveBeenCalled()
    expect(useCodeWindowStore.getState().isDirty).toBe(true)
  })

  it.each([
    ['Left | right', null, '|'],
    ['Left', 'Foot | side', '|'],
    ['Left; right', null, ';'],
  ])(
    'names the separator in a qualifier button (%s, group %s)',
    async (label, qualifierGroup, separator) => {
      seed(
        layoutWith(
          makeButton('q', { label, qualifierGroup, buttonType: 'qualifier' })
        )
      )
      useCodeWindowStore.setState({ isDirty: true })

      await expect(
        useCodeWindowStore.getState().saveLayout('/p')
      ).rejects.toThrow(`Button "${label}" contains "${separator}"`)
      expect(commands.saveCodeWindowLayout).not.toHaveBeenCalled()
    }
  )

  it('saves text headers that contain the separator', async () => {
    vi.mocked(commands.saveCodeWindowLayout).mockResolvedValue({
      status: 'ok',
      data: null,
    })
    seed(
      layoutWith(makeButton('h', { label: 'Phase; notes', buttonType: 'text' }))
    )
    useCodeWindowStore.setState({ isDirty: true })

    await useCodeWindowStore.getState().saveLayout('/p')
    expect(commands.saveCodeWindowLayout).toHaveBeenCalledTimes(1)
  })
})
