import { create } from 'zustand'
import type { CodeWindowSnapshot } from '@/lib/cross-window-sync'
import { useAnnotationRetagStore } from './annotationRetagStore'
import { useCodeWindowStore } from './codeWindowStore'

interface BridgeState {
  snapshot: CodeWindowSnapshot | null
  ready: boolean
  busy: boolean
  pendingWrites: number
  startWrite: () => void
  endWrite: () => void
  receive: (snapshot: CodeWindowSnapshot, clientId?: string) => boolean
  reset: () => void
}

/** Standalone window mirror, never a second annotation persistence owner. */
export const useCodeWindowBridgeStore = create<BridgeState>((set, get) => ({
  snapshot: null,
  ready: false,
  busy: false,
  pendingWrites: 0,
  startWrite: () =>
    set(state => ({ pendingWrites: state.pendingWrites + 1, busy: true })),
  endWrite: () =>
    set(state => ({
      pendingWrites: Math.max(0, state.pendingWrites - 1),
      busy: state.pendingWrites > 1,
    })),
  receive: (snapshot, clientId) => {
    const previous = get().snapshot
    if (
      previous &&
      previous.authorityId !== snapshot.authorityId &&
      previous.authorityStartedAt >= snapshot.authorityStartedAt
    )
      return false
    if (
      previous?.authorityId === snapshot.authorityId &&
      previous.sequence >= snapshot.sequence
    )
      return false
    set({
      snapshot,
      ready:
        snapshot.connected &&
        (clientId === undefined || snapshot.clientId === clientId),
    })
    useAnnotationRetagStore.setState({
      session: snapshot.session,
      error: snapshot.error,
    })
    const code = useCodeWindowStore.getState()
    if (code.isEditMode !== snapshot.isEditMode)
      code.setEditMode(snapshot.isEditMode)
    if (snapshot.pendingButtonId && snapshot.pendingAnnotationId)
      code.setPending(snapshot.pendingButtonId, snapshot.pendingAnnotationId)
    else code.clearPending()
    code.setTargetQualifiers(snapshot.targetQualifiers ?? null)
    code.setTargetTeam(snapshot.targetTeam ?? null)
    code.setTargetCodes(snapshot.targetCodes ?? null)
    return true
  },
  reset: () => {
    set({ ready: false })
    useAnnotationRetagStore.setState({ session: null, error: null })
  },
}))
