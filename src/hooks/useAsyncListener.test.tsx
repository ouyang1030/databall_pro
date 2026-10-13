import { renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger } from '@/lib/logger'
import { useAsyncListener } from './useAsyncListener'

describe('useAsyncListener', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('delivers payloads to the latest handler without re-subscribing and cleans up on unmount', async () => {
    let registeredCallback: ((value: number) => void) | null = null
    const unlisten = vi.fn()
    const subscribe = vi.fn((cb: (value: number) => void) => {
      registeredCallback = cb
      return Promise.resolve(unlisten)
    })

    const firstHandler = vi.fn()
    const secondHandler = vi.fn()

    const { rerender, unmount } = renderHook(
      ({ handler }) => useAsyncListener(subscribe, handler),
      { initialProps: { handler: firstHandler } }
    )

    await Promise.resolve()
    registeredCallback!(1)
    expect(firstHandler).toHaveBeenCalledWith(1)

    rerender({ handler: secondHandler })
    expect(subscribe).toHaveBeenCalledTimes(1)

    registeredCallback!(2)
    expect(secondHandler).toHaveBeenCalledWith(2)
    expect(firstHandler).toHaveBeenCalledTimes(1)

    unmount()
    expect(unlisten).toHaveBeenCalledTimes(1)
  })

  it('unsubscribes immediately if unmounted before subscribe resolves', async () => {
    let resolveUnlisten!: (fn: () => void) => void
    let registeredCallback: (() => void) | null = null
    const unlisten = vi.fn()
    const subscribe = vi.fn((cb: () => void) => {
      registeredCallback = cb
      return new Promise<() => void>(resolve => {
        resolveUnlisten = resolve
      })
    })
    const handler = vi.fn()

    const { unmount } = renderHook(() => useAsyncListener(subscribe, handler))
    unmount()

    // Event arriving after unmount but before unlisten resolves is dropped
    registeredCallback!()
    expect(handler).not.toHaveBeenCalled()

    resolveUnlisten(unlisten)
    await Promise.resolve()
    expect(unlisten).toHaveBeenCalledTimes(1)
  })

  it('skips subscription when disabled and subscribes when enabled', async () => {
    const unlisten = vi.fn()
    const subscribe = vi.fn(() => Promise.resolve(unlisten))
    const handler = vi.fn()

    const { rerender, unmount } = renderHook(
      ({ enabled }) => useAsyncListener(subscribe, handler, { enabled }),
      { initialProps: { enabled: false } }
    )

    expect(subscribe).not.toHaveBeenCalled()

    rerender({ enabled: true })
    await Promise.resolve()
    expect(subscribe).toHaveBeenCalledTimes(1)

    unmount()
    expect(unlisten).toHaveBeenCalledTimes(1)
  })

  it('logs a warning when registration fails while mounted', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    const error = new Error('ACL permission denied')
    const subscribe = vi.fn(() => Promise.reject(error))

    const { unmount } = renderHook(() =>
      useAsyncListener(subscribe, vi.fn(), { label: 'test events' })
    )
    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledWith(
        'Failed to subscribe to test events',
        { error }
      )
    })
    unmount()
  })

  it('silently ignores registration rejections after unmount during shutdown', async () => {
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => undefined)
    let rejectSubscribe!: (err: Error) => void
    const subscribe = vi.fn(
      () =>
        new Promise<() => void>((_, reject) => {
          rejectSubscribe = reject
        })
    )

    const { unmount } = renderHook(() => useAsyncListener(subscribe, vi.fn()))
    unmount()

    rejectSubscribe(new Error('IPC closed'))
    await Promise.resolve()
    await Promise.resolve()

    expect(warnSpy).not.toHaveBeenCalled()
  })
})
