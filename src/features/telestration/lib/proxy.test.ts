import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProxyStatus } from '@/lib/bindings'

const getProxyStatus = vi.hoisted(() => vi.fn())
const generateProxy = vi.hoisted(() => vi.fn())
vi.mock('@/lib/tauri-bindings', () => ({
  commands: { getProxyStatus, generateProxy },
}))

import { buildProxy, pathOfPictures } from './proxy'

const failed = (message: string) => ({
  status: 'error',
  error: { type: 'Internal', message },
})

function clipIs(status: Partial<ProxyStatus>): void {
  getProxyStatus.mockResolvedValue({
    status: 'ok',
    data: { proxyPath: null, sourceIsHdr: false, ...status },
  })
}

beforeEach(() => {
  getProxyStatus.mockReset()
  generateProxy.mockReset()
})

describe('pathOfPictures', () => {
  it('is the clip itself for normal video, with a proxy or without', async () => {
    clipIs({ proxyPath: '/p/proxies/a.proxy.mp4' })
    expect(await pathOfPictures('/p', '/p/clips/a.mp4')).toBe('/p/clips/a.mp4')
    expect(generateProxy).not.toHaveBeenCalled()
  })

  it('is the proxy of an HDR clip', async () => {
    clipIs({ sourceIsHdr: true, proxyPath: '/p/proxies/a.proxy.mp4' })
    expect(await pathOfPictures('/p', '/p/clips/a.mp4')).toBe(
      '/p/proxies/a.proxy.mp4'
    )
    expect(generateProxy).not.toHaveBeenCalled()
  })

  it('waits for the proxy that the editor is already encoding', async () => {
    clipIs({ sourceIsHdr: true })
    let finish!: (result: unknown) => void
    generateProxy.mockReturnValue(new Promise(resolve => (finish = resolve)))
    const playback = buildProxy('/p', '/p/clips/a.mp4')
    const path = pathOfPictures('/p', '/p/clips/a.mp4')
    await vi.waitFor(() => expect(getProxyStatus).toHaveBeenCalled())
    finish({ status: 'ok', data: '/p/proxies/a.proxy.mp4' })
    expect(await path).toBe('/p/proxies/a.proxy.mp4')
    expect((await playback).status).toBe('ok')
    expect(generateProxy).toHaveBeenCalledTimes(1)
  })

  it('fails with the reason when the proxy of an HDR clip cannot be made', async () => {
    clipIs({ sourceIsHdr: true })
    generateProxy.mockResolvedValue(failed('all encoders failed'))
    const path = () => pathOfPictures('/p', '/p/clips/a.mp4')
    await expect(path()).rejects.toThrow('all encoders failed')
    // And tries again the next time.
    await expect(path()).rejects.toThrow('all encoders failed')
    expect(generateProxy).toHaveBeenCalledTimes(2)

    getProxyStatus.mockResolvedValue(failed('could not probe'))
    await expect(path()).rejects.toThrow('could not probe')
  })
})

describe('buildProxy', () => {
  it('encodes different clips side by side', async () => {
    generateProxy.mockResolvedValue({ status: 'ok', data: 'proxy' })
    await Promise.all([
      buildProxy('/p', '/p/clips/a.mp4'),
      buildProxy('/p', '/p/clips/b.mp4'),
    ])
    expect(generateProxy.mock.calls).toEqual([
      ['/p', '/p/clips/a.mp4'],
      ['/p', '/p/clips/b.mp4'],
    ])
  })
})
