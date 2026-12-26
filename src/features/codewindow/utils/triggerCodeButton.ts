import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useCodeWindowBridgeStore } from '@/shared/stores/codeWindowBridgeStore'
import {
  captureProjectGuard,
  useProjectStore,
} from '@/shared/stores/projectStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useLiveStore } from '@/shared/stores/liveStore'
import { codeButtonTag } from '@/features/annotation/utils/annotationTag'
import {
  buttonQualifier,
  isQualifierButton,
  isSingleGroup,
  sameQualifier,
  toggledQualifiers,
} from '@/features/annotation/utils/qualifiers'
import {
  buttonTeam,
  isTeamButton,
  toggledTeam,
} from '@/features/annotation/utils/annotationTeam'
import {
  emitAnnotationChanged,
  type ButtonFeedback,
} from '@/lib/cross-window-sync'
import { codesOf, isButtonShown } from './linkedQualifiers'
import { logger } from '@/lib/logger'
import { showButtonFeedback } from './buttonFeedback'
import type { Annotation } from '@/lib/bindings'

/**
 * What a trigger did to the recording: the annotation it started or ended,
 * `'failed'` when saving it failed, `null` when there was nothing to record
 * (a retag choice, edit mode, a project that changed meanwhile).
 */
export type RecordingOutcome =
  | { kind: 'started' | 'ended'; annotation: Annotation }
  | 'failed'
  | null

let recordingQueue: Promise<unknown> = Promise.resolve()

/**
 * Main window only, and the one recording toggle for clicks and shortcuts
 * alike. Choose before ever reading or changing recording pending.
 */
export function triggerCodeButton(buttonId: string): Promise<RecordingOutcome> {
  const retag = useAnnotationRetagStore.getState()
  if (retag.session) {
    retag.chooseTag(buttonId)
    return Promise.resolve(null)
  }
  const project = useProjectStore.getState().currentProject
  const inProject = captureProjectGuard()
  const code = useCodeWindowStore.getState()
  const button = code.layout?.buttons.find(b => b.id === buttonId)
  const tag = button && codeButtonTag(button)
  if (!project || !tag || code.isEditMode) return Promise.resolve(null)
  const { currentFrame, liveTimeMs } = usePlaybackStore.getState()
  const live = useLiveStore.getState()
  if (
    live.status !== 'idle' &&
    (live.status !== 'running' ||
      live.stopError ||
      liveTimeMs === null ||
      liveTimeMs < Math.round(live.recordedSeconds * 1000))
  )
    return Promise.resolve(null)
  const recordedMs = live.liveIndex ? liveTimeMs : null
  useCodeWindowBridgeStore.getState().startWrite()
  const outcome = recordingQueue
    .then(async (): Promise<RecordingOutcome> => {
      if (
        !inProject() ||
        useAnnotationRetagStore.getState().session ||
        useCodeWindowStore.getState().isEditMode
      )
        return null
      const store = useAnnotationStore.getState()
      const pending = useCodeWindowStore.getState()
      const pendingAnnotation = store.annotations.find(
        a => a.id === pending.pendingAnnotationId
      )
      if (pendingAnnotation?.endFrame === null) {
        const closed = await store.updateAnnotation(
          project.projectDir,
          {
            id: pendingAnnotation.id,
            projectId: project.id,
            startFrame: null,
            endFrame: currentFrame,
            ...(recordedMs != null && { liveEndMs: recordedMs }),
            label: null,
            notes: null,
          },
          false
        )
        if (!inProject()) return null
        if (!closed) throw new Error('Pending annotation could not be closed')
        pending.clearPending()
        pending.setLastRecorded(closed.id)
        emitAnnotationChanged({
          projectDir: project.projectDir,
          projectId: project.id,
        })
        if (pending.pendingButtonId === buttonId)
          return { kind: 'ended', annotation: closed }
      } else if (pending.pendingAnnotationId) pending.clearPending()
      const id = crypto.randomUUID()
      const created = await store.addAnnotation(
        project.projectDir,
        {
          id,
          projectId: project.id,
          startFrame: currentFrame,
          ...(recordedMs != null && { liveStartMs: recordedMs }),
          endFrame: null,
          ...tag,
          coderId: 'user',
          schemeVersion: 'codewindow-1.0',
          notes: null,
          qualifiers: null,
          team: button.team ?? null,
        },
        false,
        buttonId
      )
      if (!inProject()) return null
      if (!created) throw new Error('Annotation was not created')
      useCodeWindowStore.getState().setPending(buttonId, id)
      useCodeWindowStore.getState().setLastRecorded(id)
      emitAnnotationChanged({
        projectDir: project.projectDir,
        projectId: project.id,
      })
      return { kind: 'started', annotation: created }
    })
    .catch((error): RecordingOutcome => {
      logger.error('Code window annotation failed', { error })
      return 'failed'
    })
    .finally(() => {
      useCodeWindowBridgeStore.getState().endWrite()
    })
  recordingQueue = outcome
  return outcome
}

/** What a qualifier button press did: `null` when it did nothing at all
 *  (edit mode, a retag session, a project that changed meanwhile). */
export type QualifierOutcome =
  | 'added'
  | 'removed'
  | 'no-target'
  | 'failed'
  | null

/**
 * Main window: keeps the store's view of the qualifier target current, its
 * qualifiers lighting qualifier buttons, its team lighting team buttons and
 * its codes showing linked ones. Unchanged values do not notify.
 */
export function refreshQualifierTarget(): void {
  const target = qualifierTarget()
  const code = useCodeWindowStore.getState()
  code.setTargetQualifiers(target?.qualifiers ?? null)
  code.setTargetTeam(target?.team ?? null)
  code.setTargetCodes(target ? codesOf(target) : null)
}

/**
 * The annotation a qualifier button acts on: the one being recorded, else the
 * one selected on the Timeline, else the one a code button last started or
 * ended since the project was opened.
 */
export function qualifierTarget(): Annotation | null {
  const { annotations, selectedAnnotationId } = useAnnotationStore.getState()
  const { pendingAnnotationId, lastRecordedAnnotationId } =
    useCodeWindowStore.getState()
  const find = (id: string | null) =>
    id ? (annotations.find(a => a.id === id) ?? null) : null
  return (
    find(pendingAnnotationId) ??
    find(selectedAnnotationId) ??
    find(lastRecordedAnnotationId)
  )
}

/**
 * Main window only. Adds the button's qualifier to the target, or removes it
 * when the target has it. Queued behind recording toggles, so a qualifier
 * pressed right after a code button reaches the annotation it starts.
 */
export function triggerQualifierButton(
  buttonId: string,
  feedback: (key: ButtonFeedback) => void = showButtonFeedback
): Promise<QualifierOutcome> {
  const project = useProjectStore.getState().currentProject
  const inProject = captureProjectGuard()
  const code = useCodeWindowStore.getState()
  const button = code.layout?.buttons.find(b => b.id === buttonId)
  if (!project || !button || !isQualifierButton(button) || code.isEditMode)
    return Promise.resolve(null)
  if (useAnnotationRetagStore.getState().session) {
    feedback('qualifiers.retagSession')
    return Promise.resolve(null)
  }
  const qualifier = buttonQualifier(button)
  const single = isSingleGroup(code.layout, qualifier.group)
  useCodeWindowBridgeStore.getState().startWrite()
  const outcome = recordingQueue
    .then(async (): Promise<QualifierOutcome> => {
      if (!inProject() || useCodeWindowStore.getState().isEditMode) return null
      if (useAnnotationRetagStore.getState().session) {
        feedback('qualifiers.retagSession')
        return null
      }
      const target = qualifierTarget()
      // A linked button the target hides changes nothing, by shortcut too.
      const shown = isButtonShown(button, {
        isEditMode: false,
        targetCodes: target ? codesOf(target) : null,
        selectedButtons: [],
      })
      if (!shown) return null
      if (!target) {
        feedback('qualifiers.noTarget')
        return 'no-target'
      }
      const had = target.qualifiers.some(q => sameQualifier(q, qualifier))
      const updated = await useAnnotationStore
        .getState()
        .setQualifiers(
          project.projectDir,
          target.id,
          toggledQualifiers(target.qualifiers, qualifier, single)
        )
      if (!inProject()) return null
      if (!updated) {
        feedback('qualifiers.saveFailed')
        return 'failed'
      }
      return had ? 'removed' : 'added'
    })
    .catch((error): QualifierOutcome => {
      logger.error('Qualifier button failed', { error })
      if (inProject()) feedback('qualifiers.saveFailed')
      return 'failed'
    })
    .finally(() => {
      useCodeWindowBridgeStore.getState().endWrite()
    })
  recordingQueue = outcome
  return outcome
}

/** What a team button press did: `null` when it did nothing at all. */
export type TeamOutcome = 'set' | 'cleared' | 'no-target' | 'failed' | null

/**
 * Main window only. Gives the qualifier target the button's team, or clears
 * it when the target has that team already. Queued behind recording toggles
 * like qualifier buttons, so it reaches an annotation a code button starts.
 */
export function triggerTeamButton(
  buttonId: string,
  feedback: (key: ButtonFeedback) => void = showButtonFeedback
): Promise<TeamOutcome> {
  const project = useProjectStore.getState().currentProject
  const inProject = captureProjectGuard()
  const code = useCodeWindowStore.getState()
  const button = code.layout?.buttons.find(b => b.id === buttonId)
  if (!project || !button || !isTeamButton(button) || code.isEditMode)
    return Promise.resolve(null)
  if (useAnnotationRetagStore.getState().session) {
    feedback('annotation.team.retagSession')
    return Promise.resolve(null)
  }
  const team = buttonTeam(button)
  useCodeWindowBridgeStore.getState().startWrite()
  const outcome = recordingQueue
    .then(async (): Promise<TeamOutcome> => {
      if (!inProject() || useCodeWindowStore.getState().isEditMode) return null
      if (useAnnotationRetagStore.getState().session) {
        feedback('annotation.team.retagSession')
        return null
      }
      const target = qualifierTarget()
      const shown = isButtonShown(button, {
        isEditMode: false,
        targetCodes: target ? codesOf(target) : null,
        selectedButtons: [],
      })
      if (!shown) return null
      if (!target) {
        feedback('annotation.team.noTarget')
        return 'no-target'
      }
      const next = toggledTeam(target.team, team)
      const updated = await useAnnotationStore
        .getState()
        .setTeam(project.projectDir, target.id, next)
      if (!inProject()) return null
      if (!updated) {
        feedback('annotation.team.saveFailed')
        return 'failed'
      }
      return next ? 'set' : 'cleared'
    })
    .catch((error): TeamOutcome => {
      logger.error('Team button failed', { error })
      if (inProject()) feedback('annotation.team.saveFailed')
      return 'failed'
    })
    .finally(() => {
      useCodeWindowBridgeStore.getState().endWrite()
    })
  recordingQueue = outcome
  return outcome
}

/** The one entry for clicks, shortcuts and the independent window's
 *  requests: a qualifier button qualifies, a team button sets the team, any
 *  other button records. */
export function triggerButton(
  buttonId: string,
  feedback: (key: ButtonFeedback) => void = showButtonFeedback
): Promise<RecordingOutcome | QualifierOutcome | TeamOutcome> {
  const button = useCodeWindowStore
    .getState()
    .layout?.buttons.find(b => b.id === buttonId)
  if (button && isQualifierButton(button))
    return triggerQualifierButton(buttonId, feedback)
  if (button && isTeamButton(button))
    return triggerTeamButton(buttonId, feedback)
  return triggerCodeButton(buttonId)
}
