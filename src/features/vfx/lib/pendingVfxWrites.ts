/**
 * Persistence promises can outlive the hook instance that created them during
 * a clip switch. Keep a module-level boundary so window close waits for those
 * old-clip writes as well as the currently mounted clip's debounce flush.
 */
const pendingWrites = new Set<Promise<void>>()

export function trackPendingVfxWrite(write: Promise<void>): Promise<void> {
  pendingWrites.add(write)
  void write.finally(() => pendingWrites.delete(write))
  return write
}

export async function waitForPendingVfxWrites(): Promise<void> {
  while (pendingWrites.size > 0) {
    await Promise.allSettled([...pendingWrites])
  }
}
