import { beforeEach, describe, expect, it, vi } from 'vitest'
import { commands } from '@/lib/bindings'
import type { Annotation, CodeButton, Project } from '@/lib/bindings'
import type {
  CodeWindowRequest,
  CodeWindowSnapshot,
} from '@/lib/cross-window-sync'
import { createCodeWindowAuthority } from './codeWindowAuthority'
import { useAnnotationRetagStore as retag } from '@/shared/stores/annotationRetagStore'
import { useAnnotationStore as annotations } from '@/shared/stores/annotationStore'
import { useCodeWindowStore as code } from '@/shared/stores/codeWindowStore'
import { useCodeWindowBridgeStore as mirror } from '@/shared/stores/codeWindowBridgeStore'
import { useProjectStore as projects } from '@/shared/stores/projectStore'
import { useUIStore as ui } from '@/shared/stores/uiStore'
import { usePlaybackStore as playback } from '@/shared/stores/playbackStore'
import { useUndoStore as history } from '@/shared/stores/undoStore'

vi.mock('@/lib/bindings', () => ({
  commands: {
    createAnnotation: vi.fn(),
    updateAnnotation: vi.fn(),
    retagAnnotation: vi.fn(),
  },
}))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
const b: CodeButton = {
  id: 'b',
  label: 'Press',
  category: 'Defense',
  subcategory: null,
  color: '#123456',
  shortcut: 'k',
  x: 0,
  y: 0,
  width: 20,
  height: 20,
  parentId: null,
  zIndex: 0,
}
const c: CodeButton = {
  ...b,
  id: 'c',
  label: 'Counter',
  category: 'Transition',
}
const annotation: Annotation = {
  id: 'a',
  projectId: 'p',
  category: 'Attack',
  subcategory: null,
  label: 'Corner',
  startFrame: 10,
  endFrame: 100,
  coderId: 'coder',
  schemeVersion: 'v1',
  notes: null,
  qualifiers: [],
  team: null,
  clipPath: null,
  createdAt: '',
  updatedAt: '',
}
let states: CodeWindowSnapshot[]
let authority: ReturnType<typeof createCodeWindowAuthority>
const latest = () => states.at(-1)!
function request(
  state = latest(),
  action:
    | { kind: 'tag'; buttonId: string }
    | { kind: 'ready' | 'closed' | 'commit' | 'cancel' | 'snapshot' }
): CodeWindowRequest {
  return {
    ...action,
    sourceWindow: 'code-window',
    clientId: 'client',
    id: crypto.randomUUID(),
    authorityId: state.authorityId,
    revision: state.revision,
    projectId: state.projectId,
    sessionId: state.session?.id ?? null,
  }
}
async function connect() {
  await authority.handle(request(latest(), { kind: 'ready' }))
}

beforeEach(() => {
  vi.clearAllMocks()
  projects.setState({
    currentProject: { id: 'p', projectDir: '/project' } as Project,
    projectEpoch: 0,
  })
  annotations.setState({
    annotations: [annotation],
    selectedAnnotationId: 'a',
    isLoading: false,
    error: null,
  })
  code.setState({
    isEditMode: false,
    layout: { version: 'v1', buttons: [b, c] },
    pendingButtonId: null,
    pendingAnnotationId: null,
  })
  ui.setState({ codeWindowEmbedded: false, codeWindowOpen: false })
  retag.setState({ session: null, error: null, lastSaved: null })
  mirror.setState({ snapshot: null, ready: false, busy: false })
  history.getState().clear()
  playback.setState({ currentFrame: 120 })
  states = []
  authority = createCodeWindowAuthority(state => states.push(state))
  authority.broadcast()
  vi.mocked(commands.createAnnotation).mockImplementation(
    async (_path, input) => ({
      status: 'ok',
      data: {
        ...annotation,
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
      data: {
        ...annotations.getState().annotations.find(a => a.id === input.id)!,
        endFrame: input.endFrame,
      },
    })
  )
})

describe('main authority and mode fences', () => {
  it('retains open pending for retry when closing fails without creating another annotation', async () => {
    await connect()
    annotations.setState({ annotations: [{ ...annotation, endFrame: null }] })
    code.getState().setPending(b.id, annotation.id)
    vi.mocked(commands.updateAnnotation).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Validation', message: 'Close failed' },
    })
    await authority.handle(request(latest(), { kind: 'tag', buttonId: c.id }))
    expect(code.getState().pendingAnnotationId).toBe(annotation.id)
    expect(commands.createAnnotation).not.toHaveBeenCalled()
    expect(history.getState().past).toEqual([])
  })

  it('clears a successfully closed pending even if creating the replacement recording fails', async () => {
    await connect()
    annotations.setState({ annotations: [{ ...annotation, endFrame: null }] })
    code.getState().setPending(b.id, annotation.id)
    vi.mocked(commands.createAnnotation).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Validation', message: 'Create failed' },
    })
    await authority.handle(request(latest(), { kind: 'tag', buttonId: c.id }))
    expect(annotations.getState().annotations[0]?.endFrame).toBe(120)
    expect(code.getState().pendingAnnotationId).toBeNull()
    playback.setState({ currentFrame: 200 })
    await authority.handle(request(latest(), { kind: 'tag', buttonId: b.id }))
    expect(commands.updateAnnotation).toHaveBeenCalledTimes(1)
    expect(annotations.getState().annotations.at(-1)?.startFrame).toBe(200)
  })

  it('starts a new recording when Undo or another edit has removed or closed pending', async () => {
    await connect()
    code.getState().setPending(b.id, 'deleted-by-undo')
    await authority.handle(request(latest(), { kind: 'tag', buttonId: b.id }))
    expect(commands.createAnnotation).toHaveBeenCalledTimes(1)
    expect(commands.updateAnnotation).not.toHaveBeenCalled()
    expect(code.getState().pendingAnnotationId).not.toBe('deleted-by-undo')
  })

  it('routes Enter commit to the main session once and rejects a late duplicate', async () => {
    await connect()
    retag.getState().begin()
    retag.getState().chooseTag(b.id)
    vi.mocked(commands.retagAnnotation).mockResolvedValueOnce({
      status: 'ok',
      data: {
        annotation: { ...annotation, category: b.category, label: b.label },
        previousTag: {
          category: annotation.category,
          subcategory: null,
          label: annotation.label,
        },
        previousTeam: null,
        changed: true,
      },
    })
    authority.broadcast()
    const commit = request(latest(), { kind: 'commit' })
    await authority.handle(commit)
    expect(retag.getState().session).toBeNull()
    expect(annotations.getState().annotations[0]?.label).toBe(b.label)
    expect(history.getState().past).toHaveLength(1)
    await authority.handle(commit)
    await authority.handle({ ...commit, id: crypto.randomUUID() })
    expect(commands.retagAnnotation).toHaveBeenCalledTimes(1)
    expect(commands.createAnnotation).not.toHaveBeenCalled()
  })

  it.each(['b', 'c'])(
    'does not change new project pending after an in-flight %s recording closes',
    async buttonId => {
      await connect()
      annotations.setState({ annotations: [{ ...annotation, endFrame: null }] })
      code.getState().setPending(b.id, annotation.id)
      let finish!: () => void
      vi.mocked(commands.updateAnnotation).mockImplementationOnce(async () => {
        await new Promise<void>(resolve => {
          finish = resolve
        })
        return { status: 'ok', data: { ...annotation, endFrame: 120 } }
      })
      const closing = authority.handle(
        request(latest(), { kind: 'tag', buttonId })
      )
      await vi.waitFor(() =>
        expect(commands.updateAnnotation).toHaveBeenCalled()
      )
      projects
        .getState()
        .setCurrentProject({ id: 'p', projectDir: '/other' } as Project)
      code.getState().setPending('new-button', 'new-annotation')
      finish()
      await closing
      expect(commands.createAnnotation).not.toHaveBeenCalled()
      expect(code.getState().pendingAnnotationId).toBe('new-annotation')
    }
  )

  it('discards a queued recording after closing and reopening the same project', async () => {
    await connect()
    const creating = authority.handle(
      request(latest(), { kind: 'tag', buttonId: b.id })
    )
    projects.getState().setCurrentProject(null)
    projects
      .getState()
      .setCurrentProject({ id: 'p', projectDir: '/project' } as Project)
    await creating
    expect(commands.createAnnotation).not.toHaveBeenCalled()
  })

  it('ignores old-window close and tag packets after a new instance connects', async () => {
    await connect()
    const oldClose = request(latest(), { kind: 'closed' })
    await authority.handle({
      ...request(latest(), { kind: 'ready' }),
      clientId: 'new-client',
    })
    retag.getState().begin()
    authority.broadcast()
    await authority.handle(oldClose)
    await authority.handle(request(latest(), { kind: 'tag', buttonId: b.id }))
    expect(latest().connected).toBe(true)
    expect(retag.getState().session?.draftTag).toBeNull()
    await authority.handle({
      ...request(latest(), { kind: 'tag', buttonId: b.id }),
      clientId: 'new-client',
    })
    expect(retag.getState().session?.draftButtonId).toBe(b.id)
  })

  it('requires snapshot/ready and never falls back to standalone recording', async () => {
    await authority.handle(request(latest(), { kind: 'tag', buttonId: b.id }))
    expect(commands.createAnnotation).not.toHaveBeenCalled()
    await connect()
    expect(latest().connected).toBe(true)
    await authority.handle(request(latest(), { kind: 'tag', buttonId: b.id }))
    expect(commands.createAnnotation).toHaveBeenCalledTimes(1)
    expect(latest().pendingButtonId).toBe(b.id)
  })
  it('rejects stale idle requests after entering replacement without creating a label', async () => {
    await connect()
    const stale = request(latest(), { kind: 'tag', buttonId: b.id })
    retag.getState().begin()
    authority.broadcast()
    await authority.handle(stale)
    expect(commands.createAnnotation).not.toHaveBeenCalled()
    expect(retag.getState().session?.draftTag).toBeNull()
    await authority.handle(request(latest(), { kind: 'tag', buttonId: b.id }))
    expect(retag.getState().session?.draftButtonId).toBe(b.id)
  })
  it('accepts fast candidate choices in the same revision, processing each request once', async () => {
    await connect()
    retag.getState().begin()
    authority.broadcast()
    const one = request(latest(), { kind: 'tag', buttonId: b.id })
    const two = request(latest(), { kind: 'tag', buttonId: c.id })
    await authority.handle(one)
    await authority.handle(two)
    await authority.handle(one)
    expect(retag.getState().session?.draftButtonId).toBe(c.id)
    expect(commands.createAnnotation).not.toHaveBeenCalled()
  })
  it.each(['cancel', 'save'] as const)(
    'rejects late candidate requests after %s',
    async exit => {
      await connect()
      retag.getState().begin()
      authority.broadcast()
      const late = request(latest(), { kind: 'tag', buttonId: b.id })
      if (exit === 'cancel') retag.getState().cancel()
      else await retag.getState().commit() // No candidate: save exits without a write.
      authority.broadcast()
      await authority.handle(late)
      expect(commands.createAnnotation).not.toHaveBeenCalled()
      expect(retag.getState().session).toBeNull()
    }
  )
  it('preserves toggle, auto-close, request frames and pending across rapid normal requests', async () => {
    await connect()
    const first = authority.handle(
      request(latest(), { kind: 'tag', buttonId: b.id })
    )
    playback.setState({ currentFrame: 200 })
    const second = authority.handle(
      request(latest(), { kind: 'tag', buttonId: c.id })
    )
    playback.setState({ currentFrame: 900 })
    await Promise.all([first, second])
    const created = annotations.getState().annotations.filter(a => a.id !== 'a')
    expect(created.map(a => [a.startFrame, a.endFrame])).toEqual([
      [120, 200],
      [200, null],
    ])
    expect(latest().pendingButtonId).toBe(c.id)
    playback.setState({ currentFrame: 300 })
    await authority.handle(request(latest(), { kind: 'tag', buttonId: c.id }))
    expect(commands.createAnnotation).toHaveBeenCalledTimes(2)
    expect(latest().pendingButtonId).toBeNull()
    expect(annotations.getState().annotations.at(-1)?.endFrame).toBe(300)
  })
  it('rejects same-id requests after a project directory switch', async () => {
    await connect()
    const stale = request(latest(), { kind: 'tag', buttonId: b.id })
    projects
      .getState()
      .setCurrentProject({ id: 'p', projectDir: '/other' } as Project)
    authority.broadcast()
    await authority.handle(stale)
    expect(commands.createAnnotation).not.toHaveBeenCalled()
  })
  it('rejects pre-close requests and ready messages after the connection fence advances', async () => {
    await connect()
    const staleTag = request(latest(), { kind: 'tag', buttonId: b.id })
    const staleReady = request(latest(), { kind: 'ready' })
    await authority.handle(request(latest(), { kind: 'closed' }))
    await authority.handle(staleTag)
    await authority.handle(staleReady)
    expect(commands.createAnnotation).not.toHaveBeenCalled()
    expect(latest().connected).toBe(false)
  })

  it('cancels a choosing session when the standalone window closes', async () => {
    await connect()
    retag.getState().begin()
    authority.broadcast()
    await authority.handle(request(latest(), { kind: 'closed' }))
    expect(retag.getState().session).toBeNull()
    expect(latest().connected).toBe(false)
  })
})

describe('ordered standalone snapshots', () => {
  it('ignores old sequence snapshots and old authorities without resurrecting sessions', async () => {
    await connect()
    retag.getState().begin()
    const choosing = authority.broadcast()
    retag.getState().cancel()
    const ended = authority.broadcast()
    expect(mirror.getState().receive(ended)).toBe(true)
    expect(mirror.getState().receive(choosing)).toBe(false)
    expect(retag.getState().session).toBeNull()
    const newer = createCodeWindowAuthority(state =>
      states.push(state)
    ).broadcast()
    expect(mirror.getState().receive(newer)).toBe(true)
    expect(mirror.getState().receive(ended)).toBe(false)
  })
  it('retains sequence fences across reconnect and syncs recording highlight', async () => {
    await connect()
    const previous = latest()
    await authority.handle(request(latest(), { kind: 'tag', buttonId: b.id }))
    const current = latest()
    expect(mirror.getState().receive(current)).toBe(true)
    expect(code.getState().pendingButtonId).toBe(b.id)
    mirror.getState().reset()
    expect(mirror.getState().receive(previous)).toBe(false)
    expect(mirror.getState().ready).toBe(false)
  })
})
