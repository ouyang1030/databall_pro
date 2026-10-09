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

`commands/preferences.rs` still uses the older fixed-name pattern. It is safe
there only because preference writes are serialized on the frontend; do not
copy it.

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
