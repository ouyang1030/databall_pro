import type {
  MatrixWindowRequest,
  MatrixWindowSnapshot,
} from '@/lib/cross-window-sync'
import { useAnnotationRetagStore } from '@/shared/stores/annotationRetagStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { usePlaybackStore } from '@/shared/stores/playbackStore'
import { useUIStore } from '@/shared/stores/uiStore'
import { useClipPlaylistStore } from '../stores/clipPlaylistStore'
import { useQualifierMatrixStore } from '../stores/qualifierMatrixStore'
import { playlistOrder } from './clipPlaylist'
import { changedFilter } from './fifaRowFilter'
import { buildQualifierMatrix, matrixAnnotations } from './qualifierMatrix'
import { qualifierOrder } from './qualifierOrder'
import { NO_FILTER } from './timelineFilter'

type SnapshotBody = Omit<MatrixWindowSnapshot, 'authorityId' | 'sequence'>

/** Why a matrix number cannot start a list now, if it cannot. */
function playbackBlocked(): MatrixWindowSnapshot['blocked'] {
  if (!usePlaybackStore.getState().isVideoLoaded) return 'noVideo'
  if (useAnnotationRetagStore.getState().session) return 'retag'
  return null
}

function snapshotBody(): SnapshotBody {
  const { source } = useQualifierMatrixStore.getState()
  if (!source)
    return {
      project: null,
      rows: null,
      filter: NO_FILTER,
      matrix: null,
      hiddenGroups: [],
      playlist: null,
      blocked: null,
    }
  const hiddenGroups =
    useUIStore.getState().timelineMatrixHiddenGroups[source.projectId] ?? []
  const playlist = useClipPlaylistStore.getState().playlist
  return {
    project: { id: source.projectId, name: source.projectName },
    rows: source.rows,
    filter: source.filter,
    matrix: buildQualifierMatrix(
      source.groups,
      hiddenGroups,
      qualifierOrder(useCodeWindowStore.getState().layout)
    ),
    hiddenGroups,
    playlist:
      playlist && playlist.projectId === source.projectId
        ? {
            ...playlist.source,
            index: playlist.index,
            count: playlist.ids.length,
          }
        : null,
    blocked: playbackBlocked(),
  }
}

/**
 * The main window's side of the Matrix window: it computes the matrix from
 * what the Timeline hands over, sends it while the Matrix window is open, and
 * carries out the Matrix window's requests.
 */
export function createQualifierMatrixAuthority({
  publish,
  watchWindow,
}: {
  publish: (snapshot: MatrixWindowSnapshot) => void
  /** Follows the open Matrix window until it closes. */
  watchWindow: () => void
}) {
  const authorityId = crypto.randomUUID()
  let sequence = 0
  let previous = ''

  /** Sends a snapshot if the window is open and anything changed. */
  const broadcast = (force = false) => {
    if (!useQualifierMatrixStore.getState().windowOpen) {
      previous = ''
      return
    }
    const body = snapshotBody()
    const key = JSON.stringify(body)
    if (!force && key === previous) return
    previous = key
    publish({ authorityId, sequence: ++sequence, ...body })
  }

  const handle = (request: MatrixWindowRequest) => {
    // A request comes from an open window, even one opened before a reload.
    const matrix = useQualifierMatrixStore.getState()
    if (!matrix.windowOpen) {
      matrix.setWindowOpen(true)
      watchWindow()
    }
    const source = matrix.source
    if (
      request.kind === 'snapshot' ||
      request.projectId !== source?.projectId
    ) {
      broadcast(true)
      return
    }
    const playlist = useClipPlaylistStore.getState()
    switch (request.kind) {
      case 'play': {
        if (playbackBlocked()) break
        const ref = request.row
        const group =
          typeof ref === 'string'
            ? source.groups.find(candidate => candidate.key === ref)
            : null
        if (group === undefined) break
        const ids = playlistOrder(
          matrixAnnotations(source.groups, request.row, request.column)
        )
        if (ids.length === 0) break
        playlist.start(
          source.projectId,
          {
            row:
              typeof ref === 'string'
                ? group && { key: group.key, label: group.label }
                : ref,
            column: request.column,
          },
          ids
        )
        break
      }
      case 'playlist':
        if (request.action === 'close') playlist.end()
        else if (!playbackBlocked())
          playlist.step(request.action === 'next' ? 1 : -1)
        break
      case 'grouping':
        // Beside FIFA's rows too, where it groups the other coders' rows.
        if (source.rows.canSwitch)
          useUIStore
            .getState()
            .setTimelineGroupingMode(source.projectId, request.mode)
        break
      case 'filter':
        // The team choice shows without FIFA's rows too.
        if (source.rows.fifa || source.rows.teams)
          useUIStore
            .getState()
            .setTimelineFifaFilter(
              source.projectId,
              changedFilter(source.rows, request.change)
            )
        break
      case 'hiddenGroups':
        useUIStore
          .getState()
          .setTimelineMatrixHiddenGroups(source.projectId, request.groups)
        break
    }
    broadcast(true)
  }

  return { broadcast, handle }
}
