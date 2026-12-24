# Cross-Window Sync

Every window has its own JavaScript context, so windows share no React state and no
stores. They talk through Tauri's global events, in `src/lib/cross-window-sync.ts`.

## Event Catalog

| Event Name                      | Direction                  | Payload                                  | Purpose                                                             |
| ------------------------------- | -------------------------- | ---------------------------------------- | ------------------------------------------------------------------- |
| `cross:playback-sync`           | Main → Code Window         | `{ currentFrame, isPlaying }`            | Broadcast playback state                                            |
| `cross:toggle-playback`         | Code Window → Main         | (none)                                   | Request play/pause toggle                                           |
| `cross:step-frame`              | Code Window → Main         | `{ direction: 'forward' \| 'backward' }` | Request frame step                                                  |
| `cross:annotation-changed`      | Rust, Main → Main          | `{ projectDir, projectId }`              | Load the annotations again                                          |
| `cross:layout-changed`          | Code Window → Main         | `{ projectDir }`                         | Notify button layout changed                                        |
| `cross:embed-code-window`       | Code Window → Main         | `{ embed: boolean }`                     | Apply and persist placement                                         |
| `cross:code-window-request`     | Code Window → Main         | `CodeWindowRequest`                      | Route tag/edit/save/cancel/connection actions                       |
| `cross:code-window-result`      | Main → Code Window         | `CodeWindowResult`                       | Complete a button request and display any localized feedback        |
| `cross:code-window-state`       | Main → Code Window         | `CodeWindowSnapshot`                     | Mirror session, mode and pending                                    |
| `cross:project-changed`         | Main → Code Window         | `{ projectDir }`                         | Load the active project                                             |
| `cross:project-cleared`         | Main → Code Window         | (none)                                   | Clear project state                                                 |
| `cross:request-current-project` | Code Window → Main         | (none)                                   | Ask for the active project again                                    |
| `cross:language-changed`        | Any window → other windows | `{ language }`                           | Keep translated UI in sync                                          |
| `cross:match-inputs-changed`    | Main → Telestration        | `MatchInputsChange`                      | Refresh player matches after a saved clock or active dataset change |
| `cross:matrix-state`            | Main → Matrix window       | `MatrixWindowSnapshot`                   | Everything the Matrix window shows                                  |
| `cross:matrix-request`          | Matrix window → Main       | `MatrixWindowRequest`                    | Play, steer the list, change rows and filter                        |

`theme-changed` is older and does not go through this module. `ThemeProvider` sends it to
every window with the chosen theme as a string: `light`, `dark` or `system`.

Telestration and the Matrix do not follow `cross:project-changed`. Telestration takes its
project from its URL, and the Matrix shows what the main window sends.

Every event has an `emit…` and an `on…` function in the module. Those that ask for or
report a state return a promise: await it before you close the window that sends. It only
says that the event was sent, not that anyone answered.

## Listener Cleanup Pattern

`listen()` is asynchronous, so a component can unmount before it has the function to
unsubscribe. In a component, use `useAsyncListener`, which handles that:

```typescript
import { useAsyncListener } from '@/hooks/useAsyncListener'

useAsyncListener(
  onPlaybackSync,
  ({ currentFrame }) => {
    /* … */
  },
  {
    enabled: !embedded,
    label: 'playback sync', // names the listener in a warning
  }
)
```

## How the Code Window works with the main window

**Playback.** The main window sends `cross:playback-sync` when the current frame changes.
Space and the arrow keys in the Code Window go back as `cross:toggle-playback` and
`cross:step-frame`.

**A click on a button.**

```
CodeWindowPanel: click
  → cross:code-window-request
    → main window: codeWindowAuthority.handle() → triggerButton()
      ├── qualifier button → triggerQualifierButton()
      ├── team button      → triggerTeamButton()
      └── code button      → triggerCodeButton()
           ├── while a tag is being changed: choose the new tag
           └── else: start or end the recording
```

An embedded Code Window calls `triggerButton()` directly.

**After a change.** These commands send `cross:annotation-changed` from Rust, and only once
the change is committed: `retag_annotation`, `set_annotation_qualifiers`,
`set_annotation_team`, `import_fifa_timeline` and `replace_annotations`. Recording with a
code button sends it from the main window. Other changes update the store directly.

**Embedding and closing.** Embedding sends `cross:embed-code-window`. The main window saves
the placement (`uiStore.codeWindowEmbedded`), and the Code Window asks to close. Closing
does not change the saved placement; it only ends a tag change that was not saved.
`openCodeWindow()` detaches it again, and restores the earlier placement if that fails.

## Add an event

In `cross-window-sync.ts`, add the name, the payload type, an `emit…` and an `on…`
function, and a test in `cross-window-sync.test.ts`. Subscribe with `useAsyncListener`,
and add the event to the table above.

## Qualifier matrix window

The Matrix window (`QualifierMatrixWindow`) computes nothing and reads or
writes no project data. `useQualifierMatrixAuthority` mounts in MainWindow and
builds `cross:matrix-state` snapshots from the Timeline's `qualifierMatrixStore`
source, the clip list, the hidden groups and the Code Window layout (for the
order of qualifiers). It sends only while the Matrix window is open — set by
`openMatrixWindow`, by any request, or on mount by finding the window after the
main window reloaded — and only when the snapshot changed; it does not follow
the playhead. A snapshot carries `authorityId` and `sequence`: the Matrix window
drops older sequences of the same authority and takes any from a new one
(`newerSnapshot`).

`cross:matrix-request` kinds: `snapshot` (sent on mount, retried at 0.5, 1.5
and 3 s until a snapshot arrives), `play` (a row key or null, a qualifier or
null), `playlist` (previous, next, close), `grouping` (the row control, wherever the
rows can switch), `filter` (the whole new `TimelineFilter`; the panel shows the
`options` of the snapshot) and `hiddenGroups`, all applied to the main window's
`uiStore`. Every kind
but `snapshot` names the project and is ignored for another one; `play` does
nothing without a video or during a tag change, which the snapshot's `blocked`
also reports. Only the main window writes `uiStore`.

## Authoritative Code Window routing

`cross:code-window-request` carries an ID, observed authority/revision/session,
project ID, client instance ID, and a typed tag/edit/commit/cancel/snapshot/ready/closed action.
`cross:code-window-state` carries authority start time, mode revision, snapshot
sequence, connected client instance ID, project ID/directory, session draft/error, edit mode, pending IDs, and
`targetQualifiers` — the qualifiers of the annotation a qualifier button would act on, which the standalone
window mirrors to light the same qualifier buttons — `targetTeam`, that annotation's team, for the team buttons — and `targetCodes`, its category, subcategory and label, by which it shows the same linked qualifier buttons and headers (see [Code Window](./code-window.md#linked-codes)).
`useCodeWindowAuthority` mounts in MainWindow, including when the workspace is
closed; `useCodeWindowMirror` mounts only in the standalone Code Window.

Each accepted tag request receives a one-time `cross:code-window-result`.
The mirror consumes a pending request ID only for the same authority, client
instance and project. A null result clears the request silently. Qualifier
and team feedback is translated at the origin. Replaying a state snapshot
cannot repeat a toast. Disconnecting or switching projects clears pending IDs.

The standalone window waits for snapshot/ready acknowledgement and sends all
Tag clicks and shortcuts through the main window. Mismatched revisions or
session identities are rejected and refreshed, never interpreted as recording.
Normal toggles serialize their mutations and capture the main playback frame
when the request arrives. Candidate selection does not access recording pending.
The mirror ignores older sequences and authorities, including on reconnect.
Closing reports an action fenced by client instance ID so an old native window
cannot cancel a newly connected window. Native destruction clears availability.
The close handler awaits notification emission before Tauri's automatic destroy;
the Code Window capability explicitly grants `core:window:allow-destroy`.
Queued recording checks the project epoch before and after each awaited write;
layout refreshes reject old projects, superseded requests, and intervening local edits.

Retag/Undo/Redo emit `cross:annotation-changed` from Rust only after a changed
transaction commits. MainWindow filters project ID **and directory** before
loading annotations; project epochs also fence late loads and mutation results.
No-op, failed, and draft replacements emit no committed-data event.

## Player matching

The editor subscribes before opening its project. A clock notification carries
the saved offset in milliseconds and drift rate. A dataset notification follows
activation even when the subsequent Pitch refresh fails. Both require the same
project ID and directory. A clock arriving during open takes precedence over
the opening read. Each change retires pending matches and roster lookups,
redraws paused plates and cancels any plate export still reading that dataset.
