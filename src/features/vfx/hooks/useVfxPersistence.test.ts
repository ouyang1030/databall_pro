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
import { ask } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'

vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: vi.fn() }))
vi.mock('sonner', () => ({
  toast: { error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() },
}))

const windowMocks = vi.hoisted(() => ({
  closeHandler: null as
    | null
    | ((event: { preventDefault: () => void }) => void | Promise<void>),
  destroy: vi.fn(async () => undefined),
  unlisten: vi.fn(),
}))

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: vi.fn(
      async (
        handler: (event: { preventDefault: () => void }) => void | Promise<void>
      ) => {
        windowMocks.closeHandler = handler
        return windowMocks.unlisten
      }
    ),
    destroy: windowMocks.destroy,
  }),
}))

vi.mock('@/lib/tauri-bindings', () => ({
  commands: {
    listVfxEffects: vi.fn(),
    saveVfxEffect: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    deleteVfxEffect: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    loadVfxHolds: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
    saveVfxHolds: vi.fn().mockResolvedValue({ status: 'ok', data: null }),
  },
}))

import { commands } from '@/lib/tauri-bindings'
import { serializeEffectPayload } from '../lib/effectSchema'
import { useVfxStore } from '@/shared/stores/vfxStore'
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

/** A stored row exactly as the app writes it — a versioned payload envelope,
 *  which is the only shape `parseEffectPayload` accepts. */
function payloadRow(effect: VfxEffect) {
  return {
    id: effect.id,
    kind: effect.kind,
    payloadJson: serializeEffectPayload(effect),
  }
}

function savedEffect(payloadJson: string): VfxEffect {
  return (JSON.parse(payloadJson) as { effect: VfxEffect }).effect
}

/**
 * Pump the microtask queue until the load and any queued write have run: the
 * load first waits for the clip's write queue, then for listVfxEffects, then
 * for loadVfxHolds, and every write is chained behind the clip's queue.
 * Wrapping in `act` keeps React's render queue happy.
 */
async function flush() {
  await act(async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve()
  })
}

beforeEach(() => {
  // Reset every mock so per-test mockResolvedValue() calls don't leak.
  vi.mocked(commands.listVfxEffects).mockReset()
  vi.mocked(commands.saveVfxEffect).mockClear()
  vi.mocked(commands.deleteVfxEffect).mockClear()
  vi.mocked(commands.loadVfxHolds).mockReset()
  vi.mocked(commands.saveVfxHolds).mockClear()
  windowMocks.closeHandler = null
  windowMocks.destroy.mockClear()
  windowMocks.unlisten.mockClear()
  // Default: empty DB.
  vi.mocked(commands.listVfxEffects).mockResolvedValue({
    status: 'ok',
    data: [],
  })
  vi.mocked(commands.loadVfxHolds).mockResolvedValue({
    status: 'ok',
    data: null,
  })
  // Wipe the store.
  useVfxStore.setState({
    effects: [],
    holds: [],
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
    await act(async () => Promise.resolve())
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
    await act(async () => Promise.resolve())
    // Only the final value should hit the DB.
    expect(commands.saveVfxEffect).toHaveBeenCalledTimes(1)
    const finalRow = vi.mocked(commands.saveVfxEffect).mock.calls.at(-1)![2]
    expect(savedEffect(finalRow.payloadJson)).toMatchObject({ width: 10 })
  })

  it('flushes the latest pending update when the hook unmounts', async () => {
    const a = arrow('a')
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(a)],
    })
    const { unmount } = renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    vi.mocked(commands.saveVfxEffect).mockClear()
    vi.useFakeTimers()

    act(() => {
      useVfxStore.getState().updateEffect<'arrow'>('a', { width: 9 })
    })
    unmount()

    expect(commands.saveVfxEffect).toHaveBeenCalledTimes(1)
    const [project, clip, row] = vi.mocked(commands.saveVfxEffect).mock
      .calls[0]!
    expect(project).toBe('/p')
    expect(clip).toBe('/p/clip.mp4')
    expect(savedEffect(row.payloadJson)).toMatchObject({ width: 9 })
  })

  it('flushes a pending update to the old clip before switching clips', async () => {
    const a = arrow('a')
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(a)],
    })
    interface Props {
      clip: string
    }
    const { rerender } = renderHook<unknown, Props>(
      ({ clip }) => useVfxPersistence('/p', clip),
      { initialProps: { clip: '/p/a.mp4' } }
    )
    await flush()
    vi.mocked(commands.saveVfxEffect).mockClear()
    vi.useFakeTimers()

    act(() => {
      useVfxStore.getState().updateEffect<'arrow'>('a', { width: 7 })
    })
    rerender({ clip: '/p/b.mp4' })

    expect(commands.saveVfxEffect).toHaveBeenCalledTimes(1)
    const [, clip, row] = vi.mocked(commands.saveVfxEffect).mock.calls[0]!
    expect(clip).toBe('/p/a.mp4')
    expect(savedEffect(row.payloadJson)).toMatchObject({ width: 7 })
  })

  it('retains failed changes across clips and retries only against their original paths', async () => {
    vi.mocked(commands.saveVfxEffect).mockResolvedValueOnce({
      status: 'error',
      error: { type: 'Database', message: 'wrong project' },
    })
    vi.mocked(ask).mockResolvedValueOnce(false)
    const { rerender } = renderHook(
      (path: string) => useVfxPersistence(path, path + '/clip.mp4'),
      { initialProps: '/A' }
    )
    await flush()
    act(() => useVfxStore.getState().addEffect(arrow('a')))
    await flush()
    rerender('/B')
    await flush()
    await windowMocks.closeHandler?.({ preventDefault: vi.fn() })
    expect(windowMocks.destroy).not.toHaveBeenCalled()
    const action = vi.mocked(toast.error).mock.calls.at(-1)?.[1]?.action
    if (!action || typeof action !== 'object' || !('onClick' in action))
      throw new Error('Missing retry')
    action.onClick({} as never)
    await flush()
    expect(commands.saveVfxEffect).toHaveBeenLastCalledWith(
      '/A',
      '/A/clip.mp4',
      expect.objectContaining({ id: 'a' })
    )
    await windowMocks.closeHandler?.({ preventDefault: vi.fn() })
    expect(windowMocks.destroy).toHaveBeenCalledOnce()
  })

  it('requires explicit discard when deletes and holds cannot be saved', async () => {
    vi.mocked(commands.deleteVfxEffect).mockRejectedValueOnce(
      new Error('locked')
    )
    vi.mocked(commands.saveVfxHolds).mockRejectedValueOnce(new Error('locked'))
    vi.mocked(ask).mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    renderHook(() => useVfxPersistence('/p', '/p/m.mp4'))
    await flush()
    act(() => {
      useVfxStore.getState().addEffect(arrow('a'), { holdAtMs: 4000 })
      useVfxStore.getState().removeEffect('a')
    })
    await windowMocks.closeHandler?.({ preventDefault: vi.fn() })
    expect(commands.saveVfxHolds).toHaveBeenCalledOnce()
    expect(commands.deleteVfxEffect).toHaveBeenCalledOnce()
    expect(windowMocks.destroy).not.toHaveBeenCalled()
    await windowMocks.closeHandler?.({ preventDefault: vi.fn() })
    expect(windowMocks.destroy).toHaveBeenCalledOnce()
  })

  it('waits for the final pending write before allowing the window to close', async () => {
    const a = arrow('a')
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(a)],
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    expect(windowMocks.closeHandler).not.toBeNull()
    vi.useFakeTimers()

    let finishWrite!: (value: { status: 'ok'; data: null }) => void
    vi.mocked(commands.saveVfxEffect).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishWrite = resolve
        })
    )
    act(() => {
      useVfxStore.getState().updateEffect<'arrow'>('a', { width: 11 })
    })

    const preventDefault = vi.fn()
    let closeRequest!: Promise<void>
    act(() => {
      closeRequest = Promise.resolve(
        windowMocks.closeHandler?.({ preventDefault })
      ).then(() => undefined)
    })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(commands.saveVfxEffect).toHaveBeenCalledOnce()
    expect(windowMocks.destroy).not.toHaveBeenCalled()

    finishWrite({ status: 'ok', data: null })
    await act(async () => closeRequest)
    expect(windowMocks.destroy).toHaveBeenCalledOnce()
  })

  it('waits for an in-flight delete before allowing the window to close', async () => {
    const a = arrow('a')
    const b = arrow('b')
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(a), payloadRow(b)],
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()

    let finishDelete!: (value: { status: 'ok'; data: null }) => void
    vi.mocked(commands.deleteVfxEffect).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishDelete = resolve
        })
    )
    act(() => useVfxStore.getState().removeEffect('a'))

    let closeRequest!: Promise<void>
    act(() => {
      closeRequest = Promise.resolve(
        windowMocks.closeHandler?.({ preventDefault: vi.fn() })
      ).then(() => undefined)
    })
    expect(windowMocks.destroy).not.toHaveBeenCalled()

    finishDelete({ status: 'ok', data: null })
    await act(async () => closeRequest)
    expect(windowMocks.destroy).toHaveBeenCalledOnce()
  })

  it('ignores a slow stale clip load that resolves after the new clip', async () => {
    let resolveA!: (value: {
      status: 'ok'
      data: ReturnType<typeof payloadRow>[]
    }) => void
    let resolveB!: (value: {
      status: 'ok'
      data: ReturnType<typeof payloadRow>[]
    }) => void
    const loadA = new Promise<{
      status: 'ok'
      data: ReturnType<typeof payloadRow>[]
    }>(resolve => {
      resolveA = resolve
    })
    const loadB = new Promise<{
      status: 'ok'
      data: ReturnType<typeof payloadRow>[]
    }>(resolve => {
      resolveB = resolve
    })
    vi.mocked(commands.listVfxEffects).mockImplementation((_project, clip) =>
      clip === '/p/a.mp4' ? loadA : loadB
    )

    interface Props {
      clip: string
    }
    const { rerender } = renderHook<unknown, Props>(
      ({ clip }) => useVfxPersistence('/p', clip),
      { initialProps: { clip: '/p/a.mp4' } }
    )
    rerender({ clip: '/p/b.mp4' })

    await act(async () => {
      resolveB({ status: 'ok', data: [payloadRow(arrow('b'))] })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(useVfxStore.getState().effects.map(effect => effect.id)).toEqual([
      'b',
    ])

    await act(async () => {
      resolveA({ status: 'ok', data: [payloadRow(arrow('a'))] })
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(useVfxStore.getState().effects.map(effect => effect.id)).toEqual([
      'b',
    ])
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
    expect(commands.deleteVfxEffect).toHaveBeenCalledWith(
      '/p',
      '/p/clip.mp4',
      'a'
    )
  })

  it('removing the last effect deletes that row, not the whole clip', async () => {
    // A whole-clip DELETE also erased rows the store never loaded; the user
    // can only have meant the effect they removed.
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
    expect(commands.deleteVfxEffect).toHaveBeenCalledWith(
      '/p',
      '/p/clip.mp4',
      'a'
    )
  })

  it('clearAll deletes each loaded effect by id', async () => {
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
    await flush()
    expect(
      vi.mocked(commands.deleteVfxEffect).mock.calls.map(call => call[2])
    ).toEqual(['a', 'b'])
  })

  it('leaves unreadable rows alone when every visible effect is removed', async () => {
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [
        payloadRow(arrow('a')),
        { id: 'future', kind: 'hologram', payloadJson: '{"version":7}' },
      ],
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()

    act(() => useVfxStore.getState().removeEffect('a'))
    await flush()
    const deleted = vi
      .mocked(commands.deleteVfxEffect)
      .mock.calls.map(c => c[2])
    expect(deleted).toEqual(['a'])
  })

  it('serializes a delete after an unresolved save so stale data cannot reappear', async () => {
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()

    let finishSave!: (value: { status: 'ok'; data: null }) => void
    vi.mocked(commands.saveVfxEffect).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishSave = resolve
        })
    )
    act(() => useVfxStore.getState().addEffect(arrow('a')))
    act(() => useVfxStore.getState().clearAll())

    expect(commands.saveVfxEffect).toHaveBeenCalledOnce()
    expect(commands.deleteVfxEffect).not.toHaveBeenCalled()

    finishSave({ status: 'ok', data: null })
    await flush()
    expect(commands.deleteVfxEffect).toHaveBeenCalledOnce()
  })

  it('a clip whose effects failed to load is not written to', async () => {
    // The store is empty because the load failed, not because the clip is:
    // writing from it would overwrite what is stored.
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'Database not initialized' },
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()

    act(() => useVfxStore.getState().addEffect(arrow('a')))
    await flush()
    expect(commands.saveVfxEffect).not.toHaveBeenCalled()
  })

  it('holds that failed to load are neither stripped nor overwritten', async () => {
    const held = { ...arrow('a'), holdId: 'h1' }
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(held)],
    })
    vi.mocked(commands.loadVfxHolds).mockResolvedValue({
      status: 'error',
      error: { type: 'Database', message: 'locked' },
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()

    expect(useVfxStore.getState().effects[0]?.holdId).toBe('h1')
    vi.useFakeTimers()
    act(() =>
      useVfxStore
        .getState()
        .setHolds([{ id: 'h2', sourceMs: 500, holdDurationMs: 3000 }])
    )
    await act(async () => {
      vi.advanceTimersByTime(1000)
    })
    expect(commands.saveVfxHolds).not.toHaveBeenCalled()
  })

  it("reads a clip again only after that clip's queued writes land", async () => {
    let finishSave!: (value: { status: 'ok'; data: null }) => void
    vi.mocked(commands.saveVfxEffect).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finishSave = resolve
        })
    )
    const first = renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    act(() => useVfxStore.getState().addEffect(arrow('a')))
    first.unmount()

    vi.mocked(commands.listVfxEffects).mockClear()
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    expect(commands.listVfxEffects).not.toHaveBeenCalled()

    finishSave({ status: 'ok', data: null })
    await flush()
    expect(commands.listVfxEffects).toHaveBeenCalledOnce()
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
        // A real envelope, so the row reaches the id check — a bare record
        // would be turned away as unversioned before it ever got there.
        { ...payloadRow(e), id: 'row-says-this-id' },
      ],
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    expect(useVfxStore.getState().effects).toEqual([])
  })

  it('skips row kind mismatches and duplicate ids', async () => {
    const e = arrow('a')
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [{ ...payloadRow(e), kind: 'text' }, payloadRow(e), payloadRow(e)],
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    expect(useVfxStore.getState().effects).toEqual([e])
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

describe('useVfxPersistence — freeze-frame holds', () => {
  it('hydrates holds from loadVfxHolds and keeps holdId attachments', async () => {
    const e = { ...arrow('a'), holdId: 'h1' }
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(e)],
    })
    vi.mocked(commands.loadVfxHolds).mockResolvedValue({
      status: 'ok',
      data: JSON.stringify({
        version: 1,
        holds: [{ id: 'h1', sourceMs: 5000, holdDurationMs: 3000 }],
      }),
    })

    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()

    expect(useVfxStore.getState().holds).toEqual([
      { id: 'h1', sourceMs: 5000, holdDurationMs: 3000 },
    ])
    expect(useVfxStore.getState().effects[0]?.holdId).toBe('h1')
  })

  it('strips holdId from effects whose hold is missing', async () => {
    const e = { ...arrow('a'), holdId: 'gone' }
    vi.mocked(commands.listVfxEffects).mockResolvedValue({
      status: 'ok',
      data: [payloadRow(e)],
    })

    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()

    expect(useVfxStore.getState().effects[0]?.holdId).toBeUndefined()
  })

  it('a malformed holds payload degrades to no holds', async () => {
    vi.mocked(commands.loadVfxHolds).mockResolvedValue({
      status: 'ok',
      data: '{not-json',
    })
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await flush()
    expect(useVfxStore.getState().holds).toEqual([])
  })

  it('saves the holds blob (debounced) after a hold is created', async () => {
    vi.useFakeTimers()
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await act(async () => {
      await vi.runAllTimersAsync()
    })

    act(() => {
      useVfxStore.getState().addEffect(arrow('a'), { holdAtMs: 4000 })
    })
    await act(async () => {
      await vi.runAllTimersAsync()
    })

    expect(commands.saveVfxHolds).toHaveBeenCalled()
    const [, , payload] = vi.mocked(commands.saveVfxHolds).mock.calls.at(-1)!
    const parsed = JSON.parse(payload as string) as {
      version: number
      holds: { sourceMs: number }[]
    }
    expect(parsed.version).toBe(1)
    expect(parsed.holds[0]?.sourceMs).toBe(4000)
  })

  it('clears the holds row when the last hold is removed', async () => {
    vi.useFakeTimers()
    renderHook(() => useVfxPersistence('/p', '/p/clip.mp4'))
    await act(async () => {
      await vi.runAllTimersAsync()
    })

    act(() => {
      useVfxStore.getState().addEffect(arrow('a'), { holdAtMs: 4000 })
    })
    const holdId = useVfxStore.getState().holds[0]?.id ?? ''
    act(() => {
      useVfxStore.getState().removeHold(holdId)
    })
    await act(async () => {
      await vi.runAllTimersAsync()
    })

    const [, , payload] = vi.mocked(commands.saveVfxHolds).mock.calls.at(-1)!
    expect(payload).toBeNull()
  })
})
