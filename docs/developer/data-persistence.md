# Data Persistence

Where Databallpro keeps data on disk, and the rules for writing it.

## Choosing a Storage Method

| Data                                             | Store                     | Scope   | Frontend owner                             |
| ------------------------------------------------ | ------------------------- | ------- | ------------------------------------------ |
| Theme, language, pitch appearance, last project  | `preferences.json`        | App     | TanStack Query (`services/preferences.ts`) |
| Annotations, project metadata, VFX, calibrations | `project.sqlite`          | Project | Zustand store                              |
| Tracking frames, provider datasets, AI tracking  | `project-tracking.duckdb` | Project | Zustand store                              |
| Code Window layout                               | `code-window.json`        | Project | Zustand store                              |
| Derived media (proxies, frame indexes)           | `proxies/`                | Project | none — rebuilt on demand                   |

```
Need to persist something?
├─ Small, app-global, read at startup, written rarely? → preferences.json
├─ Rows the user creates or edits?                     → project.sqlite
├─ Per-frame or per-sample data, aggregated in queries? → project-tracking.duckdb
└─ Regenerable from the source video?                   → proxies/, never a database
```

Everything goes through a Rust command; the webview never opens these files.
On the frontend, project data lives in a Zustand store that calls `commands.*`
and refreshes on the app's own events. TanStack Query is used for preferences
only — see [state-management.md](./state-management.md) for why a `useQuery`
over project data is a mistake here.

## File Locations

```
<app data dir>/                      # com.databallpro.app
└── preferences.json

<project dir>/                       # chosen by the user
├── project.sqlite                   # + -wal / -shm while open
├── project-tracking.duckdb
├── code-window.json
├── <video files>
└── proxies/
    ├── <stem>.proxy.mp4             # ≤1080p playback proxy
    └── <stem>-<hash>.index.json     # frame index (PTS per frame)
```

The frame index name carries a hash of the full source path. A clips directory
can hold `camera-a/match.mp4` and `camera-b/match.mp4`, and a basename-only
cache made them overwrite each other. Key any new per-video cache the same way.
Both caches are fresh only while at least as new as their source.

A project is a directory. It is self-contained and movable: nothing inside the
app data directory refers to project contents except `last_project_path`.

### Paths stored inside a project

A row that names a file in the project must still name it after the folder is
renamed, moved to another disk or copied to another computer. Write the path
with `utils::path::to_project_relative` and read it back with
`from_project_relative`:

| File is…                   | Stored as                                    |
| -------------------------- | -------------------------------------------- |
| inside the project folder  | relative to it, `/`-separated: `clips/a.mp4` |
| outside the project folder | the absolute path, unchanged                 |

The conversion happens in Rust, at the command. The webview goes on sending and
receiving absolute paths, so no component has to know the rule.

| Data                               | Keyed or located by         | Moves with the folder                              |
| ---------------------------------- | --------------------------- | -------------------------------------------------- |
| Telestration effects and holds     | project-relative clip path  | yes; not for a clip outside the folder             |
| Annotation auto-clips              | project-relative clip path  | yes                                                |
| Main video (`projects.video_path`) | project-relative video path | yes; a video outside the folder has to be relinked |
| AI tracking, calibration           | clip file name              | yes                                                |
| Proxies                            | clip file stem              | yes                                                |
| Frame index                        | hash of the full clip path  | rebuilt on first use                               |
| Recent projects, manual clip order | app data / `localStorage`   | no — per computer                                  |

Every reader of `projects.video_path` has to resolve it, including a query that
bypasses `load_project`. The fused export is one: given an unresolved path it
finds no frame index and falls back to a linear clock without an error, which
puts a variable-frame-rate export out of step.

A stored absolute path may come from another operating system, and
`Path::is_absolute` and `Path::file_name` only read the paths of the system
they run on: Windows does not call `/Users/…` absolute, and macOS takes all of
`C:\a\b.mp4` for one file name. Take the file name of a stored absolute path
with `utils::path::absolute_path_file_name`. `from_project_relative` returns
any system's absolute path as it is.

Three things are left from before paths were stored this way:

- `vfx_effects` / `vfx_holds` rows keyed by an in-project clip's absolute path
  are moved to the relative key when the project is opened
  (`commands::vfx::relativize_clip_keys`). A row whose relative key is already
  taken keeps its absolute key, so a newer edit is never overwritten. An
  absolute key under a folder the project has since been moved away from is
  not recognised and stays as it is.
- An `annotations.clip_path` that is still absolute is used as it is while its
  file exists; once it does not, or when another operating system wrote the
  path, the same file name under `<project>/clips/` is used instead
  (`commands::annotation::clip_location`). Reading never rewrites the row; the
  next write stores the relative form.
- A `projects.video_path` that is absolute and inside the project folder is
  moved to the relative form when the project is opened
  (`commands::project::relativize_video_path`). One that points into a folder
  the project has since been moved away from stays as it is, and the user
  relinks it. The video is never looked up by its file name: names like
  `match.mov` repeat, and the wrong video would put every annotation and the
  sync on other footage without an error. Builds up to v0.7.5 do not resolve
  the relative form and normally ask for the video to be relinked.

Do not add another exception. A new column that names a project file goes
through the two functions from the start.

## Atomic Writes (Critical)

Any file a reader could observe half-written is written beside its destination
and renamed over it. Use `src-tauri/src/utils/fs.rs`; do not hand-roll it.

| Helper                          | Use for                                                   |
| ------------------------------- | --------------------------------------------------------- |
| `write_atomically`              | Produce a file from a writer closure (exports, JSON, CSV) |
| `copy_atomically`               | Copy an existing file over a destination                  |
| `temporary_sibling` + `replace` | An external tool (FFmpeg) writes the temporary itself     |

```rust
// ✅ GOOD
crate::utils::fs::write_atomically(&dest, |writer| Ok(writer.write_all(bytes)?))?;

// ❌ BAD: fixed temp name — two concurrent saves share it and corrupt each other
let temp = dest.with_extension("tmp");
std::fs::write(&temp, bytes)?;
std::fs::rename(&temp, &dest)?;

// ❌ BAD: back up, then rename — leaves a moment with no destination file
std::fs::rename(&dest, &backup)?;
std::fs::rename(&temp, &dest)?;
```

What the helper gets right, and why each point matters:

- **Unique temporary name** (UUID): concurrent writers cannot collide, so no
  lock is needed around a save.
- **Same directory as the destination**: the rename never crosses a volume.
- **Extension kept last** (`.name.<uuid>.tmp.mp4`): FFmpeg picks its muxer from
  the extension.
- **Temporary removed on every failure path**: a failed trim or proxy encode
  leaves nothing behind.
- **`std::fs::rename` replaces atomically on all three platforms**, so there is
  no backup dance and no platform branch.

## Preferences

`AppPreferences` (`src-tauri/src/types.rs`) is the whole schema. To add a field:

1. Add it to the struct with `#[serde(default = ...)]` so existing files load.
2. Add it to `Default`, and validate it in `save_preferences` if it is an enum
   in disguise (see `validate_theme`).
3. Add it to the fallback object in `preferencesQueryOptions`.
4. `npm run rust:bindings`.

Writes go through `useUpdatePreferences`, which takes a **patch**, merges it
into the current value, and runs with a serial mutation scope. That is what
prevents two settings changed in quick succession from overwriting each other.
Do not call `commands.savePreferences` directly from a component.

## Project Databases

Both databases are Tauri-managed singletons (`SqliteDb`, `DuckDb`) shared by
every window and command.

### One session, two connections

A project is a SQLite + DuckDB **pair**. Opening or creating a project prepares
both candidate connections, runs every migration, reads the project metadata,
and only then publishes them together through `db::commit_project_session`,
holding both connection mutexes. No command can observe SQLite from one project
and DuckDB from another. See [rust-architecture.md](./rust-architecture.md).

Reopening the path that is already connected is a no-op. The Code Window calls
`open_project` after the main window has, and on Windows a second open would
collide with the file lock.

### Access

```rust
// ✅ GOOD: every query goes through the locking preamble
sqlite.with_conn(|conn| { /* read */ })?;
sqlite.with_conn_mut(|conn| { /* transaction */ })?;

// ❌ BAD: opening the project file yourself
rusqlite::Connection::open(project_dir.join("project.sqlite"))?;
```

Long DuckDB jobs (AI tracking, provider import) take a `DuckDbWriteLease` for
the exact database path, so a project switch cannot hand their writes to a
different project. Database work is blocking: run it through
`commands/blocking.rs`, not directly on the async runtime.

### SQLite migrations

`MIGRATIONS` in `src-tauri/src/db/sqlite.rs` is an append-only list of
`(version, sql)`. `init_schema` applies each pending entry in its own
transaction and records it in `schema_version`.

- **Never edit an existing entry.** Add a new numbered one.
- An `ALTER TABLE ... ADD COLUMN` migration must also be registered in
  `migration_columns_already_present`. Databases from before versioning
  already have some of those columns, and re-running the `ALTER` fails with
  `duplicate column name`.
- A rebuild migration (`CREATE TABLE x_vN` → copy → drop → rename) is the
  pattern for anything SQLite cannot `ALTER`.

`annotations.qualifiers` (v23) holds an annotation's qualifiers as a JSON array
of `{ "group": string | null, "text": string }`, in the order they were added;
NULL, as older rows hold, reads as none. v23 turned every string of the
never-used `tags` column (v6) into a qualifier without group; `tags` stays in
the table and is no longer read or written.

`annotations.team` (v24) is the team an annotation belongs to, as its side:
`home`, `away`, or NULL for none; a `CHECK` refuses anything else. Older rows
read as none. Which club a side is comes from the active tracking dataset's
team names, so the column never holds a name. `set_annotation_team` changes it
alone, on the terms of `set_annotation_qualifiers`: it writes only while the
stored team is still the one the caller expects.

### DuckDB schema changes

`init_schema` in `src-tauri/src/db/duckdb.rs` does three things on every open,
in this order:

1. **The baseline batch.** Idempotent statements only — `CREATE TABLE IF NOT
EXISTS` in the current shape, `ADD COLUMN IF NOT EXISTS` for additions.
2. **Shape-checked rebuilds.** `rekey_provider_events_by_event_id` looks for the
   old `canonical_event_id` column and, only if it is there, rebuilds
   `provider_events` keyed by `event_id` in one transaction. DuckDB cannot alter
   a primary key in place, so the rows are copied aside with the new key
   computed, the table dropped and created again, and the rows copied back.
3. **`MIGRATIONS`.** The same append-only `(version, sql)` ledger as SQLite,
   one transaction and one `schema_version` row per entry.

The rekey is decided by the table's shape and not by a ledger version because a
ledger version is only a claim. One real project file already recorded version
2 — written by a development build in July 2026 for a migration that did not
survive — while its table was unchanged; a rekey numbered 2 was silently skipped
there and every provider query then failed on a missing column. Unit tests did
not show this; migrating copies of real project files did.

- `MIGRATIONS` entries are numbered from `FIRST_FREE_MIGRATION_VERSION` (3).
  Entry 3 is a marker with no SQL of its own: it is recorded once the rekey
  has left the table in its new shape, so that a build from before the rekey
  finds a ledger newer than it knows and logs that, where it would otherwise
  only fail on the missing column. It is never read to decide anything. The
  next real migration is 4.
- A change that leaves existing files unusable when skipped should check the
  shape it is changing, as the rekey does.
- Before trusting a schema change, run it on copies of real project files:
  `DBP_SYNC_APPLY=<copy> cargo test --release --lib sync_apply_to_copy -- --ignored --nocapture`
  opens a copy through `init_schema`.
- A read-only connection cannot be upgraded. A tool that opens a project file
  read-only (`sync/bench.rs`) checks for the new column and says what to do.
- A build older than a project file will fail where a table it reads has
  changed. Downgrades are not supported.

DuckDB schema and its tables are covered in
[tracking-data.md](./tracking-data.md).

### Replace, don't append

Writers that regenerate a set of rows (AI tracking for a clip, a provider
re-import) stage the new rows and swap them in one transaction. A failure rolls
back to the previous data instead of leaving a mix.

## Path Safety

A path from the webview is untrusted input. Validate it with
`src-tauri/src/utils/path.rs` before touching the filesystem:

| Function               | Use when                                               |
| ---------------------- | ------------------------------------------------------ |
| `validate_path`        | The file or directory must already exist               |
| `validate_parent_path` | The leaf is about to be created (save-as, new project) |
| `resolve_within`       | A request path must stay inside a serving root         |

```rust
// ❌ BAD: lexical — `root.join("../../etc/passwd")` still "starts with" root
if !root.join(request).starts_with(&root) { reject() }

// ✅ GOOD
let file = crate::utils::path::resolve_within(&root, request)?;
```

## Disk Space

Check `utils::disk::available_bytes` before a write that can be large (live
capture, burn-in export). It returns `u64::MAX` when the volume cannot be
queried, so a failed check permits the write: the guard exists to give a clear
message early, not to be the last line of defence.
