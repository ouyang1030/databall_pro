import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useVfxStore } from '@/shared/stores/vfxStore'
import type { VfxEffect } from '../types'

const commandMocks = vi.hoisted(() => ({
  loadAiTrackIdsForVideo: vi.fn(),
}))

vi.mock('@/lib/tauri-bindings', () => ({ commands: commandMocks }))

import { useStaleTrackBindings } from './useStaleTrackBindings'

function spotlight(id: string, trackId?: number, radiusM = 1.5): VfxEffect {
  return {
    id,
    kind: 'spotlight',
    center: [0.5, 0.5],
    variant: 'ring',
    color: '#ef4444',
    radiusM,
    ringStyle: 'rise-shadow',
    trackId,
  } as VfxEffect
}

const notice = () => useTrackingStore.getState().aiTracking.error

beforeEach(() => {
  vi.clearAllMocks()
  useVfxStore.getState().setEffects([])
  useTrackingStore.setState(state => ({
    aiTracking: { ...state.aiTracking, error: null },
  }))
})

describe('useStaleTrackBindings', () => {
  it('reports bindings whose player the clip no longer has', async () => {
    // The field failure: the clip was re-tracked, so the ids these effects
    // hold were never issued by the current run. Before the tracker continued
    // numbering above the high-water mark they would have aliased *other*
    // players; now they dangle, and the effect just never draws — which looks
    // exactly like an occlusion unless something says otherwise.
    useVfxStore.getState().setEffects([spotlight('a', 7), spotlight('b', 2)])
    commandMocks.loadAiTrackIdsForVideo.mockResolvedValue({
      status: 'ok',
      data: [44, 45, 46],
    })

    renderHook(() => useStaleTrackBindings('proj', 'clip.mp4'))

    await waitFor(() => expect(notice()).toContain('lost their player: 2'))
    expect(notice()).toContain('re-tracked')
  })

  it('says nothing when every binding still resolves', async () => {
    useVfxStore.getState().setEffects([spotlight('a', 7)])
    commandMocks.loadAiTrackIdsForVideo.mockResolvedValue({
      status: 'ok',
      data: [7, 8],
    })

    renderHook(() => useStaleTrackBindings('proj', 'clip.mp4'))

    await waitFor(() =>
      expect(commandMocks.loadAiTrackIdsForVideo).toHaveBeenCalled()
    )
    expect(notice()).toBeNull()
  })

  it('does not call an untracked clip stale', async () => {
    // No rows at all means the clip has never been tracked, not that the
    // binding went bad. The AI Tracking panel already covers that case, and
    // claiming otherwise would fire on every freshly opened clip.
    useVfxStore.getState().setEffects([spotlight('a', 7)])
    commandMocks.loadAiTrackIdsForVideo.mockResolvedValue({
      status: 'ok',
      data: [],
    })

    renderHook(() => useStaleTrackBindings('proj', 'clip.mp4'))

    await waitFor(() =>
      expect(commandMocks.loadAiTrackIdsForVideo).toHaveBeenCalled()
    )
    expect(notice()).toBeNull()
  })

  it('never asks when nothing is bound', () => {
    useVfxStore.getState().setEffects([spotlight('a')])
    renderHook(() => useStaleTrackBindings('proj', 'clip.mp4'))
    expect(commandMocks.loadAiTrackIdsForVideo).not.toHaveBeenCalled()
  })

  it('does not re-ask when an effect changes but its binding does not', async () => {
    // The store replaces `effects` on every edit, so keying the check on the
    // array itself fired an IPC round-trip per pointer move while dragging.
    // Only the *set of bound ids* is a question worth re-asking.
    useVfxStore.getState().setEffects([spotlight('a', 7)])
    commandMocks.loadAiTrackIdsForVideo.mockResolvedValue({
      status: 'ok',
      data: [7],
    })

    const { rerender } = renderHook(() =>
      useStaleTrackBindings('proj', 'clip.mp4')
    )
    await waitFor(() =>
      expect(commandMocks.loadAiTrackIdsForVideo).toHaveBeenCalledTimes(1)
    )

    // Same binding, different geometry — nothing to re-check.
    act(() => {
      useVfxStore.getState().setEffects([spotlight('a', 7, 3)])
    })
    rerender()
    await waitFor(() =>
      expect(commandMocks.loadAiTrackIdsForVideo).toHaveBeenCalledTimes(1)
    )

    // A new binding *is* a new question.
    act(() => {
      useVfxStore.getState().setEffects([spotlight('a', 7), spotlight('b', 9)])
    })
    rerender()
    await waitFor(() =>
      expect(commandMocks.loadAiTrackIdsForVideo).toHaveBeenCalledTimes(2)
    )
  })

  it('retracts its own notice once the bindings resolve again', async () => {
    useVfxStore.getState().setEffects([spotlight('a', 7)])
    commandMocks.loadAiTrackIdsForVideo.mockResolvedValue({
      status: 'ok',
      data: [44],
    })

    const { rerender } = renderHook(() =>
      useStaleTrackBindings('proj', 'clip.mp4')
    )
    await waitFor(() => expect(notice()).toContain('lost their player: 1'))

    // The user re-binds to a player the clip actually has.
    commandMocks.loadAiTrackIdsForVideo.mockResolvedValue({
      status: 'ok',
      data: [44],
    })
    act(() => {
      useVfxStore.getState().setEffects([spotlight('a', 44)])
    })
    rerender()

    await waitFor(() => expect(notice()).toBeNull())
  })

  it('leaves a notice it did not post alone', async () => {
    // The slot is shared with the tracking pipeline and the right panel.
    // Clearing someone else's message would hide a real failure.
    useVfxStore.getState().setEffects([spotlight('a', 7)])
    commandMocks.loadAiTrackIdsForVideo.mockResolvedValue({
      status: 'ok',
      data: [7],
    })
    useTrackingStore.getState().setAITrackingNotice('tracking failed to start')

    renderHook(() => useStaleTrackBindings('proj', 'clip.mp4'))

    await waitFor(() =>
      expect(commandMocks.loadAiTrackIdsForVideo).toHaveBeenCalled()
    )
    expect(notice()).toBe('tracking failed to start')
  })

  it('counts effects, not ids, and sees bindings beyond the base trackId', async () => {
    // Two halos on one lost player are two effects to re-bind; a chain node
    // bound to a lost player counts too.
    useVfxStore.getState().setEffects([
      spotlight('a', 7),
      spotlight('b', 7),
      {
        id: 'chain',
        kind: 'linkedRings',
        nodes: [{ center: [0.1, 0.1], trackId: 3 }, { center: [0.2, 0.2] }],
        color: '#fff',
        radiusM: 1,
        ringStyle: 'rise-shadow',
      } as unknown as VfxEffect,
    ])
    commandMocks.loadAiTrackIdsForVideo.mockResolvedValue({
      status: 'ok',
      data: [44],
    })

    renderHook(() => useStaleTrackBindings('proj', 'clip.mp4'))

    await waitFor(() => expect(notice()).toContain('lost their player: 3'))
  })

  it('retracts its notice once no effect is bound any more', async () => {
    useVfxStore.getState().setEffects([spotlight('a', 7)])
    commandMocks.loadAiTrackIdsForVideo.mockResolvedValue({
      status: 'ok',
      data: [44],
    })
    renderHook(() => useStaleTrackBindings('proj', 'clip.mp4'))
    await waitFor(() => expect(notice()).not.toBeNull())

    act(() => useVfxStore.getState().setEffects([]))
    await waitFor(() => expect(notice()).toBeNull())
  })
})
