import { describe, expect, it, vi } from 'vitest'

import {
  installCloseFlushGuard,
  registerCloseTask,
  type CloseRequestEventLike,
} from './closeFlushGuard'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => {
    resolve = done
  })
  return { promise, resolve }
}

describe('installCloseFlushGuard', () => {
  it('prevents close and waits for persistence before destroying the window', async () => {
    const handler = {
      current: null as
        | ((event: CloseRequestEventLike) => Promise<void> | void)
        | null,
    }
    const write = deferred<undefined>()
    const destroy = vi.fn(async () => undefined)
    const window = {
      onCloseRequested: vi.fn(async callback => {
        handler.current = callback
        return () => undefined
      }),
      destroy,
    }
    await installCloseFlushGuard(window, () => write.promise)
    const preventDefault = vi.fn()

    const closing = handler.current?.({ preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    expect(destroy).not.toHaveBeenCalled()

    write.resolve(undefined)
    await closing
    expect(destroy).toHaveBeenCalledOnce()
  })

  it('coalesces repeated close requests while the flush is in progress', async () => {
    const handler = {
      current: null as
        | ((event: CloseRequestEventLike) => Promise<void> | void)
        | null,
    }
    const write = deferred<undefined>()
    const destroy = vi.fn(async () => undefined)
    const window = {
      onCloseRequested: vi.fn(async callback => {
        handler.current = callback
        return () => undefined
      }),
      destroy,
    }
    const flush = vi.fn(() => write.promise)
    await installCloseFlushGuard(window, flush)

    const firstPreventDefault = vi.fn()
    const secondPreventDefault = vi.fn()
    const firstClose = handler.current?.({
      preventDefault: firstPreventDefault,
    })
    const secondClose = handler.current?.({
      preventDefault: secondPreventDefault,
    })

    expect(firstPreventDefault).toHaveBeenCalledOnce()
    expect(secondPreventDefault).toHaveBeenCalledOnce()
    expect(flush).toHaveBeenCalledOnce()
    expect(destroy).not.toHaveBeenCalled()

    write.resolve(undefined)
    await Promise.all([firstClose, secondClose])
    expect(destroy).toHaveBeenCalledOnce()
  })

  it('allows retrying the close when flush or destroy fails', async () => {
    const handler = {
      current: null as
        | ((event: CloseRequestEventLike) => Promise<void> | void)
        | null,
    }
    const error = new Error('destroy failed')
    const onError = vi.fn()
    const destroy = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(error)
      .mockResolvedValueOnce(undefined)
    const window = {
      onCloseRequested: vi.fn(async callback => {
        handler.current = callback
        return () => undefined
      }),
      destroy,
    }
    const flush = vi.fn(async () => undefined)
    await installCloseFlushGuard(window, flush, onError)

    await handler.current?.({ preventDefault: vi.fn() })
    expect(onError).toHaveBeenCalledWith(error)

    await handler.current?.({ preventDefault: vi.fn() })
    expect(flush).toHaveBeenCalledTimes(2)
    expect(destroy).toHaveBeenCalledTimes(2)
  })

  it('waits for registered export cancellation before destroying', async () => {
    const handler = {
      current: null as
        | ((event: CloseRequestEventLike) => Promise<void> | void)
        | null,
    }
    const cancelled = deferred<undefined>()
    const destroy = vi.fn(async () => undefined)
    const disposeTask = registerCloseTask(() => cancelled.promise)
    const window = {
      onCloseRequested: vi.fn(async callback => {
        handler.current = callback
        return () => undefined
      }),
      destroy,
    }
    const flush = vi.fn(async () => undefined)
    await installCloseFlushGuard(window, flush)

    const closing = handler.current?.({ preventDefault: vi.fn() })
    expect(destroy).not.toHaveBeenCalled()
    cancelled.resolve(undefined)
    await closing
    expect(flush).toHaveBeenCalledTimes(2)
    expect(destroy).toHaveBeenCalledOnce()
    disposeTask()
  })
})
