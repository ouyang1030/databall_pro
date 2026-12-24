import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Annotation, CodeButton, Project } from '@/lib/bindings'
import type { CodeWindowSnapshot } from '@/lib/cross-window-sync'
import {
  emitCodeWindowRequest,
  onCodeWindowResult,
  onCodeWindowSnapshot,
} from '@/lib/cross-window-sync'
import { toast } from 'sonner'
import { commands } from '@/lib/bindings'
import { CodeWindowPanel } from '../components/CodeWindowPanel'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useCodeWindowBridgeStore } from '@/shared/stores/codeWindowBridgeStore'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn() } }))
const { closeHandlers } = vi.hoisted(() => ({
  closeHandlers: [] as (() => void | Promise<void>)[],
}))
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    setTitle: vi.fn().mockResolvedValue(undefined),
    onCloseRequested: vi.fn(async (fn: () => void | Promise<void>) => {
      closeHandlers.push(fn)
      return vi.fn()
    }),
  }),
}))
vi.mock('@/lib/cross-window-sync', () => ({
  onCodeWindowResult: vi.fn().mockResolvedValue(vi.fn()),
  onCodeWindowSnapshot: vi.fn().mockResolvedValue(vi.fn()),
  emitCodeWindowRequest: vi.fn().mockResolvedValue(undefined),
  onPlaybackSync: vi.fn().mockResolvedValue(vi.fn()),
  emitTogglePlayback: vi.fn(),
  emitStepFrame: vi.fn(),
}))
vi.mock('@/lib/bindings', () => ({
  commands: {
    loadCodeWindowLayout: vi.fn(),
    createAnnotation: vi.fn(),
    updateAnnotation: vi.fn(),
  },
}))
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))
const button: CodeButton = {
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
const base: CodeWindowSnapshot = {
  authorityId: 'main',
  clientId: null,
  authorityStartedAt: 100,
  revision: 1,
  sequence: 1,
  connected: false,
  projectId: 'p',
  projectDir: '/project',
  session: null,
  error: null,
  isEditMode: false,
  pendingButtonId: null,
  pendingAnnotationId: null,
  targetQualifiers: null,
  targetCodes: null,
}
let receive: (snapshot: CodeWindowSnapshot) => void
const localClientId = () =>
  vi.mocked(emitCodeWindowRequest).mock.calls[0]![0].clientId
beforeEach(() => {
  vi.clearAllMocks()
  closeHandlers.length = 0
  useProjectStore.setState({
    currentProject: {
      id: 'p',
      name: 'Test',
      projectDir: '/project',
    } as Project,
  })
  useCodeWindowBridgeStore.setState({ snapshot: null, ready: false })
  useAnnotationRetagStore.setState({ session: null, error: null })
  useCodeWindowStore.setState({
    layout: { version: 'v1', buttons: [button] },
    shortcuts: { k: button },
    isEditMode: false,
  })
  vi.mocked(commands.loadCodeWindowLayout).mockResolvedValue({
    status: 'ok',
    data: { version: 'v1', buttons: [button] },
  })
  vi.mocked(onCodeWindowSnapshot).mockImplementation(async fn => {
    receive = fn
    return vi.fn<() => void>()
  })
})

describe('standalone routing', () => {
  it('waits for ready acknowledgement and routes both clicks and shortcuts without local writes', async () => {
    render(<CodeWindowPanel />)
    await waitFor(() => expect(onCodeWindowSnapshot).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('button', { name: /Press/ }))
    expect(
      vi
        .mocked(emitCodeWindowRequest)
        .mock.calls.some(([r]) => r.kind === 'tag')
    ).toBe(false)
    act(() => receive(base))
    expect(emitCodeWindowRequest).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'ready' })
    )
    act(() =>
      receive({
        ...base,
        clientId: localClientId(),
        sequence: 2,
        connected: true,
      })
    )
    fireEvent.click(screen.getByRole('button', { name: /Press/ }))
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK' })
    const tags = vi
      .mocked(emitCodeWindowRequest)
      .mock.calls.filter(([r]) => r.kind === 'tag')
    expect(tags).toHaveLength(2)
    expect(tags[0]?.[0]).toMatchObject({
      authorityId: 'main',
      revision: 1,
      sessionId: null,
      buttonId: 'b',
    })
    expect(commands.createAnnotation).not.toHaveBeenCalled()
    expect(commands.updateAnnotation).not.toHaveBeenCalled()
  })
  it('consumes click and shortcut replies once, even out of order, and drops old clients and projects', async () => {
    render(<CodeWindowPanel />)
    await waitFor(() => expect(onCodeWindowSnapshot).toHaveBeenCalled())
    const clientId = localClientId()
    act(() => receive({ ...base, clientId, connected: true, sequence: 2 }))
    const reply = vi.mocked(onCodeWindowResult).mock.calls[0]![0]
    const latest = () => vi.mocked(emitCodeWindowRequest).mock.lastCall![0].id
    fireEvent.click(screen.getByRole('button', { name: /Press/ }))
    const first = {
      requestId: latest(),
      projectId: 'p',
      authorityId: 'main',
      clientId,
      feedback: 'qualifiers.noTarget' as const,
    }
    fireEvent.keyDown(window, { key: 'k' })
    const second = {
      ...first,
      requestId: latest(),
      feedback: 'annotation.team.saveFailed' as const,
    }
    reply({ ...first, clientId: 'old' })
    reply({ ...first, authorityId: 'old' })
    reply({ ...first, projectId: 'old' })
    expect(toast.info).not.toHaveBeenCalled()
    reply(second)
    reply(first)
    reply(first)
    reply(second)
    expect(toast.info).toHaveBeenCalledOnce()
    expect(toast.error).toHaveBeenCalledOnce()
    fireEvent.keyDown(window, { key: 'k' })
    const late = { ...first, requestId: latest() }
    act(() => receive({ ...base, sequence: 3 }))
    act(() => receive({ ...base, clientId, connected: true, sequence: 4 }))
    reply(late)
    expect(toast.info).toHaveBeenCalledOnce()
  })

  it('sends the observed session identity, preserves ordered draft mirrors, and cancels via Esc', async () => {
    render(<CodeWindowPanel />)
    await waitFor(() =>
      expect(useCodeWindowStore.getState().isLoading).toBe(false)
    )
    const session = {
      id: 'retag',
      projectId: 'p',
      projectDir: '/project',
      annotationId: 'a',
      originalTag: {
        category: 'Attack',
        subcategory: null,
        label: 'Corner',
      } as Annotation,
      draftButtonId: 'b',
      draftTag: { category: 'Defense', subcategory: null, label: 'Press' },
      originalTeam: null,
      draftTeam: null,
      phase: 'choosing' as const,
    }
    act(() =>
      receive({
        ...base,
        clientId: localClientId(),
        connected: true,
        revision: 2,
        sequence: 3,
        session,
      })
    )
    expect(document.querySelector('[data-retag-draft]')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK' })
    expect(emitCodeWindowRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'tag', sessionId: 'retag', revision: 2 })
    )
    act(() =>
      useCodeWindowStore.setState({
        shortcuts: { enter: button, escape: button },
      })
    )
    fireEvent.keyDown(window, { key: 'Enter', repeat: true })
    fireEvent.keyDown(window, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true })
    expect(emitCodeWindowRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'tag' })
    )
    const focused = screen.getByRole('button', { name: /Press/ })
    focused.focus()
    expect(fireEvent.keyDown(focused, { key: 'Enter' })).toBe(false)
    expect(emitCodeWindowRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'commit',
        sessionId: 'retag',
        revision: 2,
      })
    )
    expect(commands.createAnnotation).not.toHaveBeenCalled()
    expect(commands.updateAnnotation).not.toHaveBeenCalled()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(emitCodeWindowRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'cancel', sessionId: 'retag' })
    )
    act(() => receive({ ...base, sequence: 2, connected: true }))
    expect(useAnnotationRetagStore.getState().session?.id).toBe('retag')
  })
  it('reports closing once and ignores snapshots delivered during native close', async () => {
    render(<CodeWindowPanel />)
    await waitFor(() =>
      expect(useCodeWindowStore.getState().isLoading).toBe(false)
    )
    act(() => receive({ ...base, connected: true, sequence: 2 }))
    await act(async () => closeHandlers[0]?.())
    expect(emitCodeWindowRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'closed' })
    )
    act(() => receive({ ...base, sequence: 3, connected: false }))
    expect(emitCodeWindowRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'closed' })
    )
  })
  it('requests a new handshake when a snapshot belongs to a previous native window', async () => {
    render(<CodeWindowPanel />)
    await waitFor(() =>
      expect(useCodeWindowStore.getState().isLoading).toBe(false)
    )
    act(() =>
      receive({
        ...base,
        connected: true,
        clientId: 'previous-window',
        sequence: 2,
      })
    )
    expect(useCodeWindowBridgeStore.getState().ready).toBe(false)
    expect(emitCodeWindowRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ kind: 'ready', clientId: localClientId() })
    )
    act(() =>
      receive({
        ...base,
        connected: true,
        clientId: localClientId(),
        sequence: 3,
      })
    )
    expect(useCodeWindowBridgeStore.getState().ready).toBe(true)
  })
})
