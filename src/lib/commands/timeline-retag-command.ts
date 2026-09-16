import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'

/** The sole entry is the timeline toolbar; all activations share this action. */
export async function activateTimelineRetag(): Promise<void> {
  const store = useAnnotationRetagStore.getState()
  if (store.session) await store.commit()
  else store.begin()
}
