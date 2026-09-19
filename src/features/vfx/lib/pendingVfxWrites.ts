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

/**
 * One write queue per clip, shared by every hook instance that touches it.
 *
 * Each `useVfxPersistence` instance used to own its queue. Switching A → B → A
 * quickly left the first A instance flushing its pending edits on its own
 * queue while the second A instance loaded the clip and started writing on a
 * new one: the load could read the value before the flush, and the flush
 * could land after — and overwrite — the next edit. Keyed by clip, the writes
 * for a clip happen in one order, and a load waits for them (see
 * `waitForClipWrites`).
 */
const clipTails = new Map<string, Promise<void>>()

export function clipWriteKey(projectPath: string, clipPath: string): string {
  return `${projectPath}\n${clipPath}`
}

/**
 * Run `operation` after every write already queued for the clip — or right
 * away, synchronously, when nothing is queued, so a new effect's save is
 * already in flight if the window closes a moment later.
 */
export function enqueueClipWrite(
  key: string,
  operation: () => Promise<void>
): Promise<void> {
  const tail = clipTails.get(key)
  let write: Promise<void>
  if (tail) {
    write = tail.then(operation, operation)
  } else {
    try {
      write = operation()
    } catch (error) {
      write = Promise.reject(error)
    }
  }
  const settled = write.catch(() => undefined)
  clipTails.set(key, settled)
  void settled.then(() => {
    if (clipTails.get(key) === settled) clipTails.delete(key)
  })
  return trackPendingVfxWrite(write)
}

/** Resolves once every write queued for the clip so far has settled. */
export function waitForClipWrites(key: string): Promise<void> {
  return clipTails.get(key) ?? Promise.resolve()
}
