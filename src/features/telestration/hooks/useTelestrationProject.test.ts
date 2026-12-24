import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type * as Sync from '@/lib/cross-window-sync'
import type { MatchInputsChange } from '@/lib/cross-window-sync'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { mockProject } from '@/test/mocks'
import {
  guardPlateExport,
  useTelestrationProject,
} from './useTelestrationProject'

const mocks = vi.hoisted(() => ({ open: vi.fn(), listen: vi.fn() }))
vi.mock('@/lib/tauri-bindings', () => ({
  commands: { openProject: mocks.open },
}))
vi.mock('@/lib/cross-window-sync', async importOriginal => ({
  ...(await importOriginal<typeof Sync>()),
  onMatchInputsChanged: mocks.listen,
}))

it('listens before opening, merges a concurrent save and retires only its own inputs', async () => {
  const project = {
    ...mockProject,
    id: 'p',
    projectDir: '/p',
    syncOffsetMs: 0,
    driftRate: 1,
  }
  useProjectStore.setState({ currentProject: null })
  useTrackingStore.setState({
    loadTrackingData: vi.fn().mockResolvedValue(true),
  })
  let send!: (change: MatchInputsChange) => void
  let ready!: () => void
  mocks.listen.mockImplementation(handler => {
    send = handler
    return new Promise(resolve => {
      ready = () => resolve(vi.fn())
    })
  })
  let finish!: () => void
  mocks.open.mockImplementation(
    () =>
      new Promise(resolve => {
        finish = () => resolve({ status: 'ok', data: project })
      })
  )
  const { result } = renderHook(() => useTelestrationProject('/p'))
  expect(mocks.open).not.toHaveBeenCalled()
  await act(async () => ready())
  await waitFor(() => expect(mocks.open).toHaveBeenCalledOnce())
  const clock = {
    kind: 'clock' as const,
    projectId: 'p',
    projectDir: '/p',
    syncOffsetMs: 45000,
    driftRate: 1.002,
  }
  await act(async () => {
    send(clock)
    finish()
  })
  expect(result.current.projectId).toBe('p')
  expect(useTrackingStore.getState()).toMatchObject({
    syncOffset: 45,
    driftRate: 1.002,
  })
  const first = result.current.matchSignal
  act(() => {
    send({ ...clock, projectId: 'other', syncOffsetMs: 1 })
    send({ ...clock, projectDir: '/copy', syncOffsetMs: 2 })
    send(clock)
  })
  expect(first.aborted).toBe(false)
  act(() => send({ ...clock, driftRate: 1.003 }))
  expect(first.aborted).toBe(true)
  expect(useProjectStore.getState().currentProject).toMatchObject({
    syncOffsetMs: 45000,
    driftRate: 1.003,
  })
  const exporting = new AbortController()
  const notify = vi.fn()
  const unguard = guardPlateExport(
    result.current.matchSignal,
    exporting,
    notify
  )
  act(() => send({ kind: 'dataset', projectDir: '/p', projectId: 'p' }))
  expect(exporting.signal.aborted).toBe(true)
  expect(notify).toHaveBeenCalledOnce()
  expect(result.current.matchEpoch).toBe(2)
  unguard()
})
