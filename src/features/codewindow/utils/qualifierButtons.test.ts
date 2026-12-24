import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emit } from '@tauri-apps/api/event'
import { toast } from 'sonner'
import { commands } from '@/lib/bindings'
import type { Annotation, CodeButton, Project, Qualifier } from '@/lib/bindings'
import type { CodeWindowRequest } from '@/lib/cross-window-sync'
import { createCodeWindowAuthority } from './codeWindowAuthority'
import {
  qualifierTarget,
  refreshQualifierTarget,
  triggerButton,
  triggerQualifierButton,
} from './triggerCodeButton'
import { useAnnotationRetagStore as retag } from '@/shared/stores/annotationRetagStore'
import { useAnnotationStore as annotations } from '@/shared/stores/annotationStore'
import { useCodeWindowStore as code } from '@/shared/stores/codeWindowStore'
import { useCodeWindowBridgeStore as bridge } from '@/shared/stores/codeWindowBridgeStore'
import { useProjectStore as projects } from '@/shared/stores/projectStore'
import { usePlaybackStore as playback } from '@/shared/stores/playbackStore'
import { useUndoStore as history } from '@/shared/stores/undoStore'

vi.mock('@/lib/bindings', () => ({
  commands: {
    createAnnotation: vi.fn(),
    updateAnnotation: vi.fn(),
    setAnnotationQualifiers: vi.fn(),
    retagAnnotation: vi.fn(),
  },
}))
vi.mock('sonner', () => ({
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

const base = {
  color: '#123456',
  x: 0,
  y: 0,
  width: 10,
  height: 5,
  subcategory: null,
  parentId: null,
  shortcut: null,
  zIndex: 0,
}
const press: CodeButton = {
  ...base,
  id: 'press',
  label: 'Press',
  category: 'Defending',
}
const qualifier = (
  id: string,
  label: string,
  group: string | null
): CodeButton => ({
  ...base,
  id,
  label,
  category: '',
  buttonType: 'qualifier',
  qualifierGroup: group,
})
const wonButton = qualifier('won', 'Won', 'Outcome')
const lostButton = qualifier('lost', 'Lost', 'Outcome')
const won: Qualifier = { group: 'Outcome', text: 'Won' }
const lost: Qualifier = { group: 'Outcome', text: 'Lost' }
const ten: Qualifier = { group: 'Player', text: '10' }

const annotation = (id: string, qualifiers: Qualifier[] = []): Annotation => ({
  id,
  projectId: 'p',
  category: 'Attacking',
  subcategory: null,
  label: id,
  startFrame: 10,
  endFrame: 100,
  coderId: 'user',
  schemeVersion: 'v1',
  notes: null,
  qualifiers,
  team: null,
  clipPath: null,
  createdAt: '',
  updatedAt: '',
})
const stored = (id: string) =>
  annotations.getState().annotations.find(a => a.id === id)!

beforeEach(() => {
  vi.clearAllMocks()
  projects.setState({
    currentProject: { id: 'p', projectDir: '/project' } as Project,
    projectEpoch: 0,
  })
  annotations.setState({
    annotations: [annotation('x'), annotation('y')],
    selectedAnnotationId: null,
    isLoading: false,
    error: null,
  })
  code.setState({
    isEditMode: false,
    layout: {
      version: 'v1',
      buttons: [press, wonButton, lostButton],
      qualifierGroups: [{ name: 'Outcome', single: true }],
    },
    pendingButtonId: null,
    pendingAnnotationId: null,
    lastRecordedAnnotationId: null,
    targetQualifiers: null,
    targetCodes: null,
  })
  retag.setState({ session: null, error: null, lastSaved: null })
  bridge.setState({ snapshot: null, ready: false, busy: false })
  history.getState().clear()
  playback.setState({ currentFrame: 120 })
  // The backend: compare against the stored list, then replace it.
  vi.mocked(commands.setAnnotationQualifiers).mockImplementation(
    async (_path, input) => {
      const current = stored(input.id)
      if (JSON.stringify(current.qualifiers) !== JSON.stringify(input.expected))
        return {
          status: 'error',
          error: { type: 'Validation', message: 'changed' },
        }
      return {
        status: 'ok',
        data: {
          annotation: { ...current, qualifiers: input.qualifiers },
          previous: current.qualifiers,
          changed:
            JSON.stringify(current.qualifiers) !==
            JSON.stringify(input.qualifiers),
        },
      }
    }
  )
  vi.mocked(commands.createAnnotation).mockImplementation(
    async (_path, input) => ({
      status: 'ok',
      data: {
        ...annotation(input.id!),
        ...input,
        id: input.id!,
        qualifiers: [],
        createdAt: '',
        updatedAt: '',
      },
    })
  )
  vi.mocked(commands.updateAnnotation).mockImplementation(
    async (_path, input) => ({
      status: 'ok',
      data: { ...stored(input.id), endFrame: input.endFrame },
    })
  )
})

describe('the target of a qualifier button', () => {
  it('is the recording annotation before the selection, and the recording goes on', async () => {
    annotations.setState({
      annotations: [{ ...annotation('x'), endFrame: null }, annotation('y')],
      selectedAnnotationId: 'y',
    })
    code.getState().setPending(press.id, 'x')
    expect(await triggerButton(wonButton.id)).toBe('added')
    expect(stored('x').qualifiers).toEqual([won])
    expect(stored('y').qualifiers).toEqual([])
    expect(code.getState().pendingAnnotationId).toBe('x')
  })

  it('is the selection without a recording', async () => {
    annotations.setState({ selectedAnnotationId: 'y' })
    await triggerQualifierButton(wonButton.id)
    expect(stored('y').qualifiers).toEqual([won])
  })

  it('is the annotation a code button last recorded without either', async () => {
    await triggerButton(press.id)
    await triggerButton(press.id)
    const recorded = code.getState().lastRecordedAnnotationId!
    annotations.setState({ selectedAnnotationId: null })
    expect(qualifierTarget()?.id).toBe(recorded)
    await triggerButton(wonButton.id)
    expect(stored(recorded).qualifiers).toEqual([won])
  })

  it('reaches a recording a code button pressed just before starts', async () => {
    const started = triggerButton(press.id)
    const qualified = triggerButton(wonButton.id)
    await Promise.all([started, qualified])
    const recording = code.getState().pendingAnnotationId!
    expect(stored(recording).qualifiers).toEqual([won])
  })

  it('is missing without recording, selection or recorded annotation', async () => {
    expect(await triggerQualifierButton(wonButton.id)).toBe('no-target')
    expect(toast.info).toHaveBeenCalledTimes(1)
    expect(commands.setAnnotationQualifiers).not.toHaveBeenCalled()
  })
})

describe('a qualifier button press', () => {
  beforeEach(() => {
    annotations.setState({
      annotations: [annotation('x', [won, ten]), annotation('y')],
      selectedAnnotationId: 'x',
    })
  })

  it('removes the qualifier the target already has', async () => {
    expect(await triggerQualifierButton(wonButton.id)).toBe('removed')
    expect(stored('x').qualifiers).toEqual([ten])
  })

  it('replaces the rest of its group in one undo step', async () => {
    await triggerQualifierButton(lostButton.id)
    expect(stored('x').qualifiers).toEqual([ten, lost])
    expect(history.getState().past).toHaveLength(1)
    await history.getState().undo()
    expect(stored('x').qualifiers).toEqual([won, ten])
    await history.getState().redo()
    expect(stored('x').qualifiers).toEqual([ten, lost])
  })

  it('does nothing in edit mode or while a tag is being changed', async () => {
    code.setState({ isEditMode: true })
    expect(await triggerQualifierButton(wonButton.id)).toBeNull()
    code.setState({ isEditMode: false })
    retag.setState({ session: { id: 's' } as never })
    expect(await triggerQualifierButton(wonButton.id)).toBeNull()
    expect(commands.setAnnotationQualifiers).not.toHaveBeenCalled()
    expect(stored('x').qualifiers).toEqual([won, ten])
  })

  it('changes nothing for a linked button the target hides', async () => {
    const scorer = {
      ...qualifier('scorer', 'Ana', 'GOALSCORER'),
      linkedCodes: ['GOAL'],
    }
    code.setState({
      layout: { version: 'v1', buttons: [press, wonButton, scorer] },
    })
    // The selected annotation is an `Attacking` one.
    expect(await triggerQualifierButton(scorer.id)).toBeNull()
    annotations.setState({ selectedAnnotationId: null })
    expect(await triggerQualifierButton(scorer.id)).toBeNull()
    expect(toast.info).not.toHaveBeenCalled()
    expect(commands.setAnnotationQualifiers).not.toHaveBeenCalled()
    // A goal shows it, and the press qualifies the goal.
    annotations.setState({
      annotations: [{ ...annotation('goal'), category: 'GOAL' }],
      selectedAnnotationId: 'goal',
    })
    expect(await triggerQualifierButton(scorer.id)).toBe('added')
    expect(stored('goal').qualifiers).toEqual([
      { group: 'GOALSCORER', text: 'Ana' },
    ])
  })

  it('reports a failed save without changing the target', async () => {
    vi.mocked(commands.setAnnotationQualifiers).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Validation', message: 'changed' },
    })
    expect(await triggerQualifierButton(wonButton.id)).toBe('failed')
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(stored('x').qualifiers).toEqual([won, ten])
    expect(history.getState().past).toEqual([])
  })
})

describe('the independent window', () => {
  it('sends no-target and retag messages to the requesting client only', async () => {
    const authority = createCodeWindowAuthority(() => {})
    const state = authority.broadcast()
    const base = {
      sourceWindow: 'code-window' as const,
      clientId: 'client',
      authorityId: state.authorityId,
      projectId: 'p',
      sessionId: null,
    }
    await authority.handle({
      ...base,
      kind: 'ready',
      id: 'ready',
      revision: state.revision,
    })
    const tag = {
      ...base,
      kind: 'tag' as const,
      id: 'click',
      buttonId: wonButton.id,
      revision: authority.broadcast().revision,
    }
    await authority.handle(tag)
    await authority.handle(tag)
    expect(emit).toHaveBeenCalledWith('cross:code-window-result', {
      clientId: 'client',
      authorityId: state.authorityId,
      projectId: 'p',
      requestId: 'click',
      feedback: 'qualifiers.noTarget',
    })
    expect(
      vi
        .mocked(emit)
        .mock.calls.filter(([name]) => name === 'cross:code-window-result')
    ).toHaveLength(1)
    retag.setState({ session: { id: 's' } as never })
    await authority.handle({
      ...tag,
      id: 'shortcut',
      sessionId: 's',
      revision: authority.broadcast().revision,
    })
    expect(emit).toHaveBeenCalledWith(
      'cross:code-window-result',
      expect.objectContaining({
        requestId: 'shortcut',
        feedback: 'qualifiers.retagSession',
      })
    )
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('qualifies through the main window and is sent the target qualifiers', async () => {
    const states: { targetQualifiers: Qualifier[] | null }[] = []
    const authority = createCodeWindowAuthority(state => states.push(state))
    authority.broadcast()
    const request = (
      kind: 'ready' | 'tag',
      buttonId?: string
    ): CodeWindowRequest => {
      const state = states.at(-1) as never as {
        authorityId: string
        revision: number
      }
      return {
        kind,
        ...(buttonId ? { buttonId } : {}),
        sourceWindow: 'code-window',
        clientId: 'client',
        id: crypto.randomUUID(),
        authorityId: state.authorityId,
        revision: state.revision,
        projectId: 'p',
        sessionId: null,
      } as CodeWindowRequest
    }
    await authority.handle(request('ready'))
    annotations.setState({ selectedAnnotationId: 'y' })
    await authority.handle(request('tag', wonButton.id))
    expect(stored('y').qualifiers).toEqual([won])
    refreshQualifierTarget()
    authority.broadcast()
    expect(states.at(-1)?.targetQualifiers).toEqual([won])
    // And its codes, for the linked qualifier buttons.
    expect((states.at(-1) as { targetCodes?: string[] })?.targetCodes).toEqual([
      'Attacking',
      'y',
    ])
  })

  it('keeps the target codes beside its qualifiers, notifying changes only', () => {
    annotations.setState({ selectedAnnotationId: 'x' })
    refreshQualifierTarget()
    expect(code.getState().targetCodes).toEqual(['Attacking', 'x'])
    const changes = vi.fn()
    const unsubscribe = code.subscribe(changes)
    refreshQualifierTarget()
    expect(changes).not.toHaveBeenCalled()
    annotations.setState({ selectedAnnotationId: null })
    refreshQualifierTarget()
    expect(code.getState().targetCodes).toBeNull()
    unsubscribe()
  })

  it('takes the target qualifiers from the snapshot it receives', () => {
    const snapshot = {
      authorityId: 'main',
      clientId: 'client',
      authorityStartedAt: 1,
      revision: 1,
      sequence: 1,
      connected: true,
      projectId: 'p',
      projectDir: '/project',
      session: null,
      error: null,
      isEditMode: false,
      pendingButtonId: null,
      pendingAnnotationId: null,
      targetQualifiers: [lost],
      targetCodes: ['GOAL'],
    }
    expect(bridge.getState().receive(snapshot, 'client')).toBe(true)
    expect(code.getState().targetQualifiers).toEqual([lost])
    expect(code.getState().targetCodes).toEqual(['GOAL'])
  })
})
