import { commands } from '@/lib/tauri-bindings'

type Encode = ReturnType<typeof commands.generateProxy>

const running = new Map<string, Encode>()

/** Encode the clip's proxy. Whoever asks while that runs waits for the same one. */
export function buildProxy(projectDir: string, clipPath: string): Encode {
  const key = JSON.stringify([projectDir, clipPath])
  const started =
    running.get(key) ??
    commands
      .generateProxy(projectDir, clipPath)
      .finally(() => running.delete(key))
  running.set(key, started)
  return started
}

/**
 * The file an export takes the clip's pictures from. For an HDR clip that is its
 * proxy, made first if need be: it has the colours of the exported picture.
 */
export async function pathOfPictures(
  projectDir: string,
  clipPath: string
): Promise<string> {
  const clip = await commands.getProxyStatus(projectDir, clipPath)
  if (clip.status === 'error') throw new Error(clip.error.message)
  if (!clip.data.sourceIsHdr) return clipPath
  if (clip.data.proxyPath) return clip.data.proxyPath
  const proxy = await buildProxy(projectDir, clipPath)
  if (proxy.status === 'error') throw new Error(proxy.error.message)
  return proxy.data
}
