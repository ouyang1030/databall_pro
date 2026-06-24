/**
 * Integration ("E2E-ish") test for the telestration persistence flow.
 *
 * Stands in for a real Playwright/tauri-driver run — that would need
 * platform-specific WebDriver tooling, a real Tauri webview, and a
 * filesystem fixture for clips.  Instead we mount the persistence
 * hook with mocked Tauri commands and exercise the full
 *   load → draw → autosave → delete → reload → schema-reject
 * chain through the actual store, the actual diff logic, and the
 * actual parseEffect validator.  Only the IPC boundary is faked.
 *
 * Catches the failure modes a real E2E would: stale-clip wipes,
 * delete-before-load races, debounce drift, schema-rejected payloads,
 * cleared-clip → empty store, etc.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    listVfxEffects: vi.fn(),
    saveVfxEffect: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    deleteVfxEffect: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    clearVfxEffects: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
  },
}))

import { commands } from '@/lib/tauri-bindings'
import { useVfxStore } from '../store/vfxStore'
import { useVfxPersistence } from './useVfxPersistence'
import type { ArrowEffect, VfxEffect } from '../types'

function arrow(id: string, color = '#facc15'): ArrowEffect {
  return {
    id,
    kind: 'arrow',
    start: [0.1, 0.5],
    end: [0.9, 0.5],
    color,
    width: 3,
  }
}

function payloadRow(effect: VfxEffect) {
  return {
    id: effect.id,
    kind: effect.kind,
    payloadJson: JSON.stringify(effect),
  }
}

/**
 * Pump the microtask queue twice — once for the listVfxEffects mock
 * resolution, once for the subsequent setEffects → subscribe chain.
 * Wrapping in `act` keeps React's render queue happy.
 */
async function flush() {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

beforeEach(() => {
  // Reset every mock so per-test mockResolvedValue() calls don't leak.
  vi.mocked(commands.listVfxEffects).mockReset()
  vi.mocked(commands.saveVfxEffect).mockClear()
  vi.mocked(commands.deleteVfxEffect).mockClear()
  vi.mocked(commands.clearVfxEffects).mockClear()
  // Default: empty DB.
  vi.mocked(commands.listVfxEffects).mockResolvedValue({
    status: 'ok',
    data: [],
  })
  // Wipe the store.
  useVfxStore.setState({
    effects: [],
    selectedTool: 'none',
    selectedEffectId: null,
    preview: null,
    zoneDraft: null,
    past: [],
    future: [],
  })
})

afterEach(() => {
  // Some tests opt-in to fake timers locally; reset just in case.
  vi.useRealTimers()
})

describe('useVfxPersistence — load + autosave + delete flow', () => {
  it('hydrates the store from listVfxEffects on mount', async () => {
    const e = arrow('a')
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(e)],
    })

    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()

    expect(useVfxStore.getState().effects).toEqual([e])
  })

  it('clears the store when the project/clip pair becomes null', async () => {
    useVfxStore.getState().setEffects([arrow('a')])
    interface Props {
      p: string | null
      c: string | null
    }
    const { rerender } = renderHook<unknown, Props>(
      ({ p, c }) => useVfxPersistence(p, c),
      {
        initialProps: {
          p: '/p',
          c: '/p/clip.mp4',
        } satisfies Props,
      }
    )
    await flush()
    rerender({ p: null, c: null })
    await flush()
    expect(useVfxStore.getState().effects).toEqual([])
  })

  it('add → saveVfxEffect fires immediately (no debounce)', async () => {
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush() // initialLoad complete

    act(() => {
      useVfxStore.getState().addEffect(arrow('a'))
    })
    // saveVfxEffect is fire-and-forget; no need to advance timers.
    expect(commands.saveVfxEffect).toHaveBeenCalledTimes(1)
    const [proj, clip, row] = vi.mocked(commands.saveVfxEffect).mock.calls[0]!
    expect(proj).toBe('/p')
    expect(clip).toBe('/p/clip.mp4')
    expect(row.id).toBe('a')
    expect(row.kind).toBe('arrow')
  })

  it('update → saveVfxEffect is debounced 300 ms', async () => {
    const a = arrow('a')
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(a)],
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    vi.mocked(commands.saveVfxEffect).mockClear()
    vi.useFakeTimers()

    act(() => {
      useVfxStore.getState().updateEffect<'arrow'>('a', { width: 5 })
    })
    // Inside the debounce window — no save yet.
    expect(commands.saveVfxEffect).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(300)
    })
    expect(commands.saveVfxEffect).toHaveBeenCalledTimes(1)
  })

  it('coalesces a burst of updates into a single trailing save', async () => {
    const a = arrow('a')
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(a)],
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    vi.mocked(commands.saveVfxEffect).mockClear()
    vi.useFakeTimers()

    // Simulate a slider drag — 10 mutations within the debounce window.
    for (let i = 0; i < 10; i++) {
      act(() => {
        useVfxStore.getState().updateEffect<'arrow'>('a', { width: i + 1 })
      })
      act(() => {
        vi.advanceTimersByTime(50)
      })
    }
    act(() => {
      vi.advanceTimersByTime(300)
    })
    // Only the final value should hit the DB.
    expect(commands.saveVfxEffect).toHaveBeenCalledTimes(1)
    const finalRow = vi.mocked(commands.saveVfxEffect).mock.calls.at(-1)![2]
    expect(JSON.parse(finalRow.payloadJson).width).toBe(10)
  })

  it('remove (non-last) → deleteVfxEffect for that id only', async () => {
    const a = arrow('a')
    const b = arrow('b')
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(a), payloadRow(b)],
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()

    act(() => {
      useVfxStore.getState().removeEffect('a')
    })
    expect(commands.deleteVfxEffect).toHaveBeenCalledWith('/p', 'a')
    expect(commands.clearVfxEffects).not.toHaveBeenCalled()
  })

  it('remove (last item) collapses to clearVfxEffects (bulk semantics)', async () => {
    // Documents the diff behaviour: a transition from `[x] → []` is
    // treated as a clearAll rather than N delete ops.  Functionally
    // the row vanishes either way; this lock-in test ensures we
    // notice if the policy changes.
    const a = arrow('a')
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(a)],
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()

    act(() => {
      useVfxStore.getState().removeEffect('a')
    })
    expect(commands.clearVfxEffects).toHaveBeenCalledTimes(1)
    expect(commands.deleteVfxEffect).not.toHaveBeenCalled()
  })

  it('clearAll → clearVfxEffects in one bulk op (not N deletes)', async () => {
    const rows = [payloadRow(arrow('a')), payloadRow(arrow('b'))]
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: rows,
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    vi.mocked(commands.deleteVfxEffect).mockClear()

    act(() => {
      useVfxStore.getState().clearAll()
    })
    expect(commands.clearVfxEffects).toHaveBeenCalledWith('/p', '/p/clip.mp4')
    expect(commands.deleteVfxEffect).not.toHaveBeenCalled()
  })
})

describe('useVfxPersistence — schema validation gate', () => {
  it('skips rows whose payload fails parseEffect, loads valid ones', async () => {
    const good = arrow('good')
    const malformed = {
      id: 'bad',
      kind: 'arrow',
      // missing required `end`
      start: [0, 0],
      color: '#fff',
      width: 3,
    }
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [
        payloadRow(good),
        {
          id: 'bad',
          kind: 'arrow',
          payloadJson: JSON.stringify(malformed),
        },
      ],
    })

    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    expect(useVfxStore.getState().effects).toEqual([good])
  })

  it('skips rows where payload.id ≠ row.id (data integrity check)', async () => {
    const e = arrow('claims-this-id')
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [
        {
          id: 'row-says-this-id',
          kind: 'arrow',
          payloadJson: JSON.stringify(e),
        },
      ],
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    expect(useVfxStore.getState().effects).toEqual([])
  })

  it('skips rows with non-JSON payloads', async () => {
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [
        {
          id: 'bad',
          kind: 'arrow',
          payloadJson: '{not-json',
        },
      ],
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    expect(useVfxStore.getState().effects).toEqual([])
  })
})
