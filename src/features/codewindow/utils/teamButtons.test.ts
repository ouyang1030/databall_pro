import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { commands } from '@/lib/bindings'
import type { Annotation, CodeButton, Project, TeamSide } from '@/lib/bindings'
import {
  refreshQualifierTarget,
  triggerButton,
  triggerTeamButton,
} from './triggerCodeButton'
import { isLinkable } from './linkedQualifiers'
import { codeButtonTag } from '@/features/annotation/utils/annotationTag'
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
    setAnnotationTeam: vi.fn(),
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
const throwIn: CodeButton = {
  ...base,
  id: 'throw-in',
  label: 'THROW IN',
  category: 'THROW IN',
}
const awayPress: CodeButton = {
  ...base,
  id: 'away-press',
  label: 'Press',
  category: 'Defending',
  team: 'away',
}
const teamButton = (team: TeamSide): CodeButton => ({
  ...base,
  id: team,
  label: team,
  category: '',
  buttonType: 'team',
  team,
})
const home = teamButton('home')
const away = teamButton('away')

const annotation = (id: string, team: TeamSide | null = null): Annotation => ({
  id,
  projectId: 'p',
  category: 'THROW IN',
  subcategory: null,
  label: 'THROW IN',
  startFrame: 10,
  endFrame: 100,
  coderId: 'user',
  schemeVersion: 'v1',
  notes: null,
  qualifiers: [],
  team,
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
    annotations: [annotation('x'), annotation('y', 'home')],
    selectedAnnotationId: null,
    isLoading: false,
    error: null,
  })
  code.setState({
    isEditMode: false,
    layout: { version: 'v1', buttons: [throwIn, awayPress, home, away] },
    pendingButtonId: null,
    pendingAnnotationId: null,
    lastRecordedAnnotationId: null,
    targetQualifiers: null,
    targetTeam: null,
    targetCodes: null,
  })
  retag.setState({ session: null, error: null, lastSaved: null })
  bridge.setState({ snapshot: null, ready: false, busy: false })
  history.getState().clear()
  playback.setState({ currentFrame: 120 })
  // The backend: compare against the stored team, then replace it.
  vi.mocked(commands.setAnnotationTeam).mockImplementation(
    async (_path, input) => {
      const current = stored(input.id)
      if (current.team !== input.expected)
        return {
          status: 'error',
          error: { type: 'Validation', message: 'changed' },
        }
      return {
        status: 'ok',
        data: {
          annotation: { ...current, team: input.team },
          previous: current.team,
          changed: current.team !== input.team,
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
})

describe('a tag button with a team', () => {
  it('records annotations of that team; one without records none', async () => {
    await triggerButton(awayPress.id)
    const pressed = code.getState().pendingAnnotationId!
    expect(stored(pressed).team).toBe('away')
    expect(vi.mocked(commands.createAnnotation).mock.calls[0]![1].team).toBe(
      'away'
    )
    vi.mocked(commands.updateAnnotation).mockResolvedValue({
      status: 'ok',
      data: { ...stored(pressed), endFrame: 120 },
    })
    await triggerButton(throwIn.id)
    expect(
      vi.mocked(commands.createAnnotation).mock.calls[1]![1].team
    ).toBeNull()
  })
})

describe('a team button', () => {
  it('records nothing and is linkable', () => {
    expect(codeButtonTag(home)).toBeNull()
    expect(isLinkable(home)).toBe(true)
    expect(isLinkable(throwIn)).toBe(false)
  })

  it('sets the team of the selection, then clears it on a second press', async () => {
    annotations.setState({ selectedAnnotationId: 'x' })
    expect(await triggerTeamButton(home.id)).toBe('set')
    expect(stored('x').team).toBe('home')
    expect(await triggerTeamButton(home.id)).toBe('cleared')
    expect(stored('x').team).toBeNull()
  })

  it('swaps a team in one undo step', async () => {
    annotations.setState({ selectedAnnotationId: 'y' })
    expect(await triggerButton(away.id)).toBe('set')
    expect(stored('y').team).toBe('away')
    expect(history.getState().past).toHaveLength(1)
    await history.getState().undo()
    expect(stored('y').team).toBe('home')
    await history.getState().redo()
    expect(stored('y').team).toBe('away')
  })

  it('reaches a recording a code button pressed just before starts', async () => {
    const started = triggerButton(throwIn.id)
    const teamed = triggerButton(away.id)
    await Promise.all([started, teamed])
    expect(stored(code.getState().pendingAnnotationId!).team).toBe('away')
  })

  it('says so without a target, and does nothing in edit mode or a retag', async () => {
    expect(await triggerTeamButton(home.id)).toBe('no-target')
    expect(toast.info).toHaveBeenCalledTimes(1)
    code.setState({ isEditMode: true })
    expect(await triggerTeamButton(home.id)).toBeNull()
    code.setState({ isEditMode: false })
    retag.setState({ session: { id: 's' } as never })
    expect(await triggerTeamButton(home.id)).toBeNull()
    expect(commands.setAnnotationTeam).not.toHaveBeenCalled()
  })

  it('routes a remote save failure without a local toast', async () => {
    annotations.setState({ selectedAnnotationId: 'y' })
    vi.mocked(commands.setAnnotationTeam).mockRejectedValueOnce(
      new Error('disk full')
    )
    const report = vi.fn()
    expect(await triggerButton(away.id, report)).toBe('failed')
    expect(report).toHaveBeenCalledExactlyOnceWith('annotation.team.saveFailed')
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('reports a failed save without changing the target', async () => {
    annotations.setState({ selectedAnnotationId: 'y' })
    vi.mocked(commands.setAnnotationTeam).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Validation', message: 'changed' },
    })
    expect(await triggerTeamButton(away.id)).toBe('failed')
    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(stored('y').team).toBe('home')
    expect(history.getState().past).toEqual([])
  })
})

describe('the target team', () => {
  it('follows the target and notifies changes only', () => {
    annotations.setState({ selectedAnnotationId: 'y' })
    refreshQualifierTarget()
    expect(code.getState().targetTeam).toBe('home')
    const changes = vi.fn()
    const unsubscribe = code.subscribe(changes)
    refreshQualifierTarget()
    expect(changes).not.toHaveBeenCalled()
    annotations.setState({ selectedAnnotationId: 'x' })
    refreshQualifierTarget()
    expect(code.getState().targetTeam).toBeNull()
    unsubscribe()
  })

  it('reaches the independent window in the snapshot', () => {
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
      targetQualifiers: null,
      targetTeam: 'away' as const,
      targetCodes: ['THROW IN'],
    }
    expect(bridge.getState().receive(snapshot, 'client')).toBe(true)
    expect(code.getState().targetTeam).toBe('away')
  })
})
