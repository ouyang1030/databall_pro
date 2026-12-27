import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react'
import { commands } from '@/lib/bindings'
import type { Annotation, CodeButton, Project } from '@/lib/bindings'
import { useAnnotationRetagStore as retag } from './annotationRetagStore'
import { useAnnotationStore as annotations } from './annotationStore'
import { useCodeWindowStore as code } from './codeWindowStore'
import { useProjectStore as projects } from './projectStore'
import { useUndoStore as history } from './undoStore'
import { usePlaybackStore as playback } from './playbackStore'
import { useUIStore as ui } from './uiStore'
import { useCodeWindowBridgeStore as bridge } from './codeWindowBridgeStore'
import {
  annotationTag,
  codeButtonTag,
  sameTag,
  tagColor,
  tagName,
} from '@/features/annotation/utils/annotationTag'
import { TimelinePanel } from '@/features/timeline/components/TimelinePanel'
import { CodeWindowPanel } from '@/features/codewindow/components/CodeWindowPanel'
import { useAnnotationEditing } from '@/features/annotation/hooks/useAnnotationEditing'
import { useAnnotationShortcuts } from '@/features/annotation/hooks/useAnnotationShortcuts'
import { useCodeWindowAuthority } from '@/features/codewindow/hooks/useCodeWindowAuthority'
import { toast } from 'sonner'
import i18n from '@/i18n/config'

vi.mock('@/lib/bindings', () => ({
  commands: {
    retagAnnotation: vi.fn(),
    createAnnotation: vi.fn(),
    updateAnnotation: vi.fn(),
    updateProjectState: vi.fn(),
  },
}))
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const original: Annotation = {
  id: 'a',
  projectId: 'p',
  category: 'Attack',
  subcategory: 'Set play',
  label: 'Corner',
  startFrame: 100,
  endFrame: 200,
  coderId: 'coder',
  schemeVersion: 'v7',
  notes: 'keep',
  qualifiers: [{ group: null, text: 'aux' }],
  team: null,
  clipPath: 'clip.mp4',
  createdAt: 'created',
  updatedAt: 'updated',
}
function button(
  id: string,
  category: string,
  label: string,
  shortcut: string
): CodeButton {
  return {
    id,
    category,
    label,
    subcategory: null,
    color: '#123456',
    shortcut,
    x: 0,
    y: 0,
    width: 20,
    height: 20,
    parentId: null,
    zIndex: 0,
  }
}
const a: CodeButton = {
  ...button('a-tag', original.category, original.label, 'q'),
  subcategory: original.subcategory,
}
const b = button('b-tag', 'Defense', 'Press', 'w')
const c = button('c-tag', 'Transition', 'Counter', 'k')
let persisted: Annotation

beforeEach(() => {
  vi.clearAllMocks()
  persisted = { ...original }
  retag.setState({ session: null, error: null, lastSaved: null })
  bridge.setState({ busy: false, ready: false, snapshot: null })
  history.getState().clear()
  projects.setState({
    currentProject: {
      id: 'p',
      name: 'Test',
      projectDir: '/project',
    } as Project,
    projectEpoch: 0,
  })
  annotations.setState({
    annotations: [original],
    selectedAnnotationId: 'a',
    isLoading: false,
    error: null,
  })
  code.setState({
    layout: { version: 'v7', buttons: [a, b, c] },
    shortcuts: { q: a, w: b, k: c },
    isEditMode: false,
    pendingButtonId: 'recording',
    pendingAnnotationId: 'open',
  })
  ui.setState({
    commandPaletteOpen: false,
    codeWindowEmbedded: true,
    codeWindowOpen: false,
    pitchPanelCollapsed: false,
  })
  playback.setState({
    currentFrame: 500,
    fps: 25,
    duration: 100,
    isVideoLoaded: true,
  })
  vi.mocked(commands.retagAnnotation).mockImplementation(
    async (_path, input) => {
      if (
        !sameTag(persisted, input.expectedTag) ||
        persisted.team !== input.expectedTeam
      )
        return {
          status: 'error',
          error: { type: 'Validation', message: 'Conflict' },
        }
      const previousTag = annotationTag(persisted)
      const previousTeam = persisted.team
      const changed =
        !sameTag(previousTag, input.tag) || previousTeam !== input.team
      if (changed)
        persisted = {
          ...persisted,
          ...input.tag,
          team: input.team,
          updatedAt: 'new',
        }
      return {
        status: 'ok',
        data: { annotation: persisted, previousTag, previousTeam, changed },
      }
    }
  )
})

afterEach(async () => {
  if (i18n.language !== 'en') {
    await act(async () => {
      await i18n.changeLanguage('en')
    })
  }
})

function choose(id = b.id) {
  retag.getState().begin()
  retag.getState().chooseTag(id)
}

describe('complete tag mapping', () => {
  it('excludes headers and accepts legacy tags', () => {
    expect(codeButtonTag({ ...b, buttonType: 'text' })).toBeNull()
    expect(codeButtonTag(b)).toEqual({
      category: 'Defense',
      subcategory: null,
      label: 'Press',
    })
  })
  it('normalizes subcategory labels and the historical Delay/Recovery spelling', () => {
    expect(
      codeButtonTag({ ...b, label: 'Set-play', subcategory: 'Set play' })?.label
    ).toBe('')
    expect(
      codeButtonTag({
        ...b,
        label: 'Delay/Recovery',
        subcategory: 'Delay and Recovery',
      })?.label
    ).toBe('')
    expect(
      codeButtonTag({ ...b, label: '抢断', subcategory: '防守' })?.label
    ).toBe('抢断')
  })
  it('matches full paths rather than a shared label and displays empty labels', () => {
    const wrong = { ...b, category: 'Other', color: '#ff0000' }
    expect(tagColor(codeButtonTag(b)!, [wrong, b])).toBe(b.color)
    expect(
      tagName({ category: 'Attack', subcategory: 'Set play', label: '' })
    ).toBe('Set play')
  })
})

describe('the team of a replacement', () => {
  const awayButton = { ...c, id: 'c-away', team: 'away' as const }

  it("takes the new button's team, and Undo restores the old one", async () => {
    code.setState({
      layout: { version: 'v7', buttons: [a, b, c, awayButton] },
    })
    choose(awayButton.id)
    expect(retag.getState().session?.draftTeam).toBe('away')
    await retag.getState().commit()
    expect(persisted.team).toBe('away')
    expect(annotationTag(persisted)).toEqual(codeButtonTag(c))
    await history.getState().undo()
    expect(persisted.team).toBeNull()
    expect(annotationTag(persisted)).toEqual(annotationTag(original))
    await history.getState().redo()
    expect(persisted.team).toBe('away')
  })

  it('keeps the annotation team when the new button has none', async () => {
    persisted = { ...original, team: 'home' }
    annotations.setState({ annotations: [persisted] })
    choose(c.id)
    expect(retag.getState().session?.draftTeam).toBe('home')
    await retag.getState().commit()
    expect(persisted.team).toBe('home')
    expect(annotationTag(persisted)).toEqual(codeButtonTag(c))
  })

  it('is a change on its own: the same code with another team saves', async () => {
    const sameCodeAway = { ...a, id: 'a-away', team: 'away' as const }
    code.setState({
      layout: { version: 'v7', buttons: [a, b, c, sameCodeAway] },
    })
    choose(sameCodeAway.id)
    await retag.getState().commit()
    expect(commands.retagAnnotation).toHaveBeenCalledTimes(1)
    expect(persisted.team).toBe('away')
    expect(annotationTag(persisted)).toEqual(annotationTag(original))
  })

  it('ends the session when the annotation team changes meanwhile', () => {
    choose(c.id)
    annotations.setState({ annotations: [{ ...original, team: 'home' }] })
    retag.getState().validate()
    expect(retag.getState().session).toBeNull()
  })
})

describe('replacement session', () => {
  it('chooses repeatedly without mutating annotation, pending, frames or history', () => {
    choose()
    retag.getState().chooseTag(c.id)
    retag.getState().chooseTag(c.id)
    expect(retag.getState().session?.draftTag).toEqual(codeButtonTag(c))
    expect(annotations.getState().annotations).toEqual([original])
    expect(code.getState().pendingAnnotationId).toBe('open')
    expect(playback.getState().currentFrame).toBe(500)
    expect(history.getState().past).toHaveLength(0)
    expect(commands.retagAnnotation).not.toHaveBeenCalled()
  })
  it('commits only the last candidate with one complete Undo/Redo snapshot', async () => {
    choose()
    retag.getState().chooseTag(c.id)
    await retag.getState().commit()
    expect(retag.getState().session).toBeNull()
    expect(persisted).toEqual({
      ...original,
      ...codeButtonTag(c),
      updatedAt: 'new',
    })
    expect(annotations.getState().selectedAnnotationId).toBe('a')
    expect(history.getState().past).toHaveLength(1)
    code.setState({ layout: null })
    await history.getState().undo()
    expect(annotationTag(persisted)).toEqual(annotationTag(original))
    await history.getState().redo()
    expect(annotationTag(persisted)).toEqual(codeButtonTag(c))
    expect(code.getState().pendingAnnotationId).toBe('open')
  })
  it.each(['none', 'original', 'cancel'] as const)(
    'exits with no write or Undo for %s',
    async kind => {
      retag.getState().begin()
      if (kind === 'original') retag.getState().chooseTag(a.id)
      if (kind === 'cancel') {
        retag.getState().chooseTag(b.id)
        retag.getState().cancel()
      } else await retag.getState().commit()
      expect(retag.getState().session).toBeNull()
      expect(commands.retagAnnotation).not.toHaveBeenCalled()
      expect(history.getState().past).toHaveLength(0)
    }
  )
  it('excludes unfinished annotations and edit mode', () => {
    annotations.setState({ annotations: [{ ...original, endFrame: null }] })
    retag.getState().begin()
    expect(retag.getState().session).toBeNull()
    annotations.setState({ annotations: [original] })
    code.setState({ isEditMode: true })
    retag.getState().begin()
    expect(retag.getState().session).toBeNull()
  })
  it('invalidates a removed or renamed candidate without changing the original', () => {
    choose()
    code.setState({ layout: { version: 'v7', buttons: [a] } })
    retag.getState().validate()
    expect(retag.getState().session?.draftTag).toBeNull()
    expect(retag.getState().error).toMatch(/changed/i)
    expect(annotations.getState().annotations).toEqual([original])
  })
  it.each(['delete', 'edit', 'external', 'project'] as const)(
    'cancels on %s invalidation',
    kind => {
      choose()
      if (kind === 'delete') annotations.setState({ annotations: [] })
      if (kind === 'edit') code.setState({ isEditMode: true })
      if (kind === 'external')
        annotations.setState({
          annotations: [{ ...original, label: 'Changed' }],
        })
      if (kind === 'project')
        projects.setState({
          currentProject: { id: 'p', projectDir: '/other' } as Project,
        })
      retag.getState().validate()
      expect(retag.getState().session).toBeNull()
    }
  )
  it.each([
    ['zh', 'Database', '更换标注按钮保存失败'],
    [
      'ja',
      'Validation',
      'アノテーションのタグが変更されました。キャンセルしてアノテーションを選択し直してください。',
    ],
    [
      'ar',
      'NotFound',
      'لم يعد التوضيح موجودًا. ألغِ العملية وحدد توضيحًا آخر.',
    ],
  ] as const)(
    'localizes %s %s failure, retains the draft and permits a single retry',
    async (language, type, message) => {
      await i18n.changeLanguage(language)
      choose()
      vi.mocked(commands.retagAnnotation).mockResolvedValueOnce({
        status: 'error',
        error: { type, message: 'Backend technical error' },
      })
      await retag.getState().commit()
      expect(retag.getState().session?.phase).toBe('choosing')
      expect(retag.getState().session?.draftButtonId).toBe(b.id)
      expect(retag.getState().error).toBe(message)
      expect(history.getState().past).toHaveLength(0)
      await retag.getState().commit()
      expect(history.getState().past).toHaveLength(1)
    }
  )
  it('localizes a rejected IPC call without losing the draft or advancing history', async () => {
    await i18n.changeLanguage('ko')
    choose()
    vi.mocked(commands.retagAnnotation).mockRejectedValueOnce(
      new Error('IPC unavailable')
    )
    await retag.getState().commit()
    expect(retag.getState().error).toBe('태그 변경을 저장하지 못했습니다')
    expect(retag.getState().session?.phase).toBe('choosing')
    expect(retag.getState().session?.draftButtonId).toBe(b.id)
    expect(history.getState().past).toHaveLength(0)
    await retag.getState().commit()
    expect(history.getState().past).toHaveLength(1)
  })
  it('blocks candidates, cancel and duplicate submit while saving', async () => {
    let finish!: () => void
    vi.mocked(commands.retagAnnotation).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = () =>
            resolve({
              status: 'ok',
              data: {
                annotation: { ...original, ...codeButtonTag(b)! },
                previousTag: annotationTag(original),
                previousTeam: null,
                changed: true,
              },
            })
        })
    )
    choose()
    const saving = retag.getState().commit()
    retag.getState().chooseTag(c.id)
    retag.getState().cancel()
    await retag.getState().commit()
    expect(retag.getState().session?.draftButtonId).toBe(b.id)
    expect(commands.retagAnnotation).toHaveBeenCalledTimes(1)
    finish()
    await saving
    expect(history.getState().past).toHaveLength(1)
  })
  it('discards late project results even when returning to the same project', async () => {
    let finish!: () => void
    vi.mocked(commands.retagAnnotation).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = () =>
            resolve({
              status: 'ok',
              data: {
                annotation: { ...original, ...codeButtonTag(b)! },
                previousTag: annotationTag(original),
                previousTeam: null,
                changed: true,
              },
            })
        })
    )
    choose()
    const saving = retag.getState().commit()
    projects
      .getState()
      .setCurrentProject({ id: 'p', projectDir: '/other' } as Project)
    retag.getState().validate()
    projects
      .getState()
      .setCurrentProject({ id: 'p', projectDir: '/project' } as Project)
    annotations.setState({ annotations: [original] })
    history.getState().clear()
    finish()
    await saving
    expect(annotations.getState().annotations).toEqual([original])
    expect(history.getState().past).toHaveLength(0)
    expect(retag.getState().session).toBeNull()
  })
  it('leaves history in place on a conflicting Undo', async () => {
    choose()
    await retag.getState().commit()
    persisted = { ...persisted, label: 'External' }
    await history.getState().undo()
    expect(history.getState().past).toHaveLength(1)
    expect(history.getState().future).toHaveLength(0)
  })
  it('guards the toast Undo against newer history', async () => {
    choose()
    await retag.getState().commit()
    const options = vi.mocked(toast.success).mock.calls.at(-1)?.[1]
    history.getState().pushCommand({
      id: 'newer',
      description: '',
      execute: vi.fn(),
      undo: vi.fn(),
    })
    const undoSpy = vi.spyOn(history.getState(), 'undo')
    const action = options?.action
    if (action && typeof action === 'object' && 'onClick' in action)
      action.onClick({} as never)
    expect(undoSpy).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalled()
    undoSpy.mockRestore()
  })
})

describe('timeline and Code Window interaction', () => {
  it('saves the last draft on Enter without activating a focused tag or its Enter shortcut', async () => {
    renderHook(() => {
      useAnnotationShortcuts()
      useAnnotationEditing()
    })
    render(<CodeWindowPanel embedded />)
    act(() => choose())
    act(() =>
      code.setState({ shortcuts: { ...code.getState().shortcuts, enter: c } })
    )
    const focusedTag = screen.getByRole('button', { name: /Counter/ })
    focusedTag.focus()
    expect(fireEvent.keyDown(focusedTag, { key: 'Enter', code: 'Enter' })).toBe(
      false
    )
    await waitFor(() => expect(retag.getState().session).toBeNull())
    expect(fireEvent.keyDown(focusedTag, { key: 'Enter', repeat: true })).toBe(
      false
    )
    expect(annotationTag(persisted)).toEqual(codeButtonTag(b))
    expect(commands.retagAnnotation).toHaveBeenCalledTimes(1)
    expect(commands.createAnnotation).not.toHaveBeenCalled()
    expect(commands.updateAnnotation).not.toHaveBeenCalled()
    expect(code.getState().pendingAnnotationId).toBe('open')
    expect(history.getState().past).toHaveLength(1)
  })

  it('Enter without a candidate exits without writing, even when Enter is a tag shortcut', async () => {
    renderHook(() => {
      useAnnotationShortcuts()
      useAnnotationEditing()
    })
    retag.getState().begin()
    code.setState({ shortcuts: { enter: c } })
    fireEvent.keyDown(window, { key: 'Enter' })
    await waitFor(() => expect(retag.getState().session).toBeNull())
    expect(commands.retagAnnotation).not.toHaveBeenCalled()
    expect(commands.createAnnotation).not.toHaveBeenCalled()
  })

  it('ignores held Enter and duplicate Enter presses while saving', async () => {
    renderHook(() => useAnnotationEditing())
    choose()
    fireEvent.keyDown(window, { key: 'Enter', repeat: true })
    expect(commands.retagAnnotation).not.toHaveBeenCalled()
    const save = vi.mocked(commands.retagAnnotation).getMockImplementation()!
    let finish!: () => void
    vi.mocked(commands.retagAnnotation).mockImplementationOnce(
      async (...args) => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
        return save(...args)
      }
    )
    fireEvent.keyDown(window, { key: 'Enter' })
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(commands.retagAnnotation).toHaveBeenCalledTimes(1)
    await act(async () => finish())
    await waitFor(() => expect(retag.getState().session).toBeNull())
  })

  it('keeps Enter in inputs, dialogs, the palette, modifier combinations and IME composition', () => {
    renderHook(() => {
      useAnnotationShortcuts()
      useAnnotationEditing()
    })
    choose()
    const input = document.createElement('input')
    document.body.append(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    input.remove()
    for (const options of [
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { shiftKey: true },
      { isComposing: true },
    ])
      fireEvent.keyDown(window, { key: 'Enter', ...options })
    for (const role of ['dialog', 'alertdialog']) {
      const dialog = document.createElement('div')
      dialog.setAttribute('role', role)
      dialog.setAttribute('data-state', 'open')
      document.body.append(dialog)
      fireEvent.keyDown(window, { key: 'Enter' })
      dialog.remove()
    }
    ui.setState({ commandPaletteOpen: true })
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(retag.getState().session?.draftButtonId).toBe(b.id)
    expect(commands.retagAnnotation).not.toHaveBeenCalled()
  })

  it('places the icon before the overlap toggle and zoom, and previews until second activation', async () => {
    render(
      <>
        <TimelinePanel />
        <CodeWindowPanel embedded />
      </>
    )
    const icon = screen.getByRole('button', { name: 'Change tag' })
    const overlap = icon.parentElement?.nextElementSibling
    expect(overlap).toContainElement(
      screen.getByRole('button', { name: 'Overlap detection' })
    )
    expect(overlap?.nextElementSibling).toBe(
      screen.getByRole('button', { name: 'Zoom out' })
    )
    fireEvent.click(icon)
    expect(
      screen.getByRole('button', { name: 'Save tag change' })
    ).toHaveAttribute('aria-pressed', 'true')
    // The hint sits before the filter and matrix icons, not between them and
    // the replacement icon.
    const hint = screen.getByText(/^Choose a Code Window tag/)
    const filterButton = screen.getByRole('button', {
      name: /^Find and filter/,
    })
    expect(
      hint.compareDocumentPosition(filterButton) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /Press/ }))
    expect(document.querySelector('[data-annotation-id="a"]')).toHaveAttribute(
      'data-retag-draft',
      'true'
    )
    expect(screen.getByText('Attack')).toBeInTheDocument()
    expect(screen.queryByText('Defense')).toBeNull()
    expect(commands.retagAnnotation).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save tag change' }))
    await waitFor(() => expect(screen.getByText('Defense')).toBeInTheDocument())
    expect(history.getState().past).toHaveLength(1)
  })
  it('locks other labels and target gestures until Esc restores the committed label', () => {
    annotations.setState({
      annotations: [original, { ...original, id: 'other', startFrame: 300 }],
    })
    renderHook(() => {
      useAnnotationEditing()
      useAnnotationShortcuts()
    })
    render(<TimelinePanel />)
    act(() => choose())
    const clip = document.querySelector('[data-annotation-id="a"]')!
    const other = document.querySelector('[data-annotation-id="other"]')!
    fireEvent.pointerDown(other, { button: 0 })
    fireEvent.pointerDown(clip, { button: 0 })
    expect(annotations.getState().selectedAnnotationId).toBe('a')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(retag.getState().session).toBeNull()
    expect(clip).not.toHaveAttribute('data-retag-draft')
  })
  it('chooses with shortcuts while isolating Undo, Delete and frame edits', () => {
    const deleteSpy = vi.spyOn(annotations.getState(), 'deleteAnnotation')
    const updateSpy = vi.spyOn(annotations.getState(), 'updateAnnotation')
    renderHook(() => {
      useAnnotationShortcuts()
      useAnnotationEditing()
    })
    choose()
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK' })
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK' })
    for (const key of ['Delete', 'Backspace', '[', ']'])
      fireEvent.keyDown(window, { key })
    fireEvent.keyDown(window, { key: 'z', metaKey: true, ctrlKey: true })
    expect(retag.getState().session?.draftButtonId).toBe(c.id)
    expect(deleteSpy).not.toHaveBeenCalled()
    expect(updateSpy).not.toHaveBeenCalled()
    expect(commands.createAnnotation).not.toHaveBeenCalled()
    expect(code.getState().pendingAnnotationId).toBe('open')
    deleteSpy.mockRestore()
    updateSpy.mockRestore()
  })
  it('clears the old selection immediately when switching same-ID projects', () => {
    renderHook(() => useCodeWindowAuthority())
    choose()
    act(() =>
      projects
        .getState()
        .setCurrentProject({ id: 'p', projectDir: '/other' } as Project)
    )
    expect(retag.getState().session).toBeNull()
    expect(annotations.getState().annotations).toEqual([])
    expect(annotations.getState().selectedAnnotationId).toBeNull()
    expect(code.getState().layout).toBeNull()
  })

  it('keeps input and modal keyboard ownership and validates store changes automatically', () => {
    renderHook(() => {
      useAnnotationShortcuts()
      useAnnotationEditing()
      useCodeWindowAuthority()
    })
    choose()
    const input = document.createElement('input')
    document.body.append(input)
    fireEvent.keyDown(input, { key: 'Escape' })
    fireEvent.keyDown(input, { key: 'k' })
    expect(retag.getState().session?.draftButtonId).toBe(b.id)
    input.remove()
    ui.setState({ commandPaletteOpen: true })
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(retag.getState().session).not.toBeNull()
    act(() => code.getState().setEditMode(true))
    expect(retag.getState().session).toBeNull()
  })
})
