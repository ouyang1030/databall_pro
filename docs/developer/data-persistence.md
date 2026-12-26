# Data Persistence

## Where data goes

| Data                                                | Stored in                 | Belongs to |
| --------------------------------------------------- | ------------------------- | ---------- |
| Theme, language, pitch look, last project           | `preferences.json`        | Computer   |
| Recent projects, view settings, panel sizes         | `localStorage`            | Computer   |
| Annotations, project details, drawings, calibration | `project.sqlite`          | Project    |
| Tracking frames, provider data, AI tracking         | `project-tracking.duckdb` | Project    |
| Code Window buttons                                 | `code-window.json`        | Project    |
| Playback copies, frame indexes                      | `proxies/`                | Project    |

What the user creates goes into SQLite, values per frame into DuckDB, and what can be made
again from the video into `proxies/`. A Rust command reads and writes all of it, except
`localStorage`. In the frontend, a [store](./state-management.md) owns the data.

```
<project folder>/
├── .research-project                the project's id
├── project.sqlite                   with -wal and -shm while open
├── project-tracking.duckdb
├── code-window.json                 and code-window.backup.json
├── clips/                           clips cut from the video
├── provider-data/<dataset id>/      sources.zip, the imported files, and exports/
└── proxies/
    ├── <source-hash>.proxy.mp4      at most 1080p and never HDR, for smooth playback
    └── <name>-<hash>.index.json     the time of every frame

<app data folder>/
├── preferences.json
├── .persisted-scope, .persisted-scope-asset    files the user has opened
├── .window-state.json
├── pitch-animation/                 pictures of a running export
└── live-ffmpeg.pids                 running captures, see ffmpeg-runtime.md
```

The frame index and playback proxy both use a hash of the source path. Two videos named
`match.mp4` in different folders have separate caches. Playback and AI decoding use the
same proxy. Moving the source or replacing it with a newer file rebuilds these caches.

## Paths stored inside a project

A project can be renamed, moved and copied to another computer. So a path inside the
project folder is stored relative to it, with `/`. A path outside is stored as it is.

Rust converts in the command, with `utils::path::to_project_relative` and
`from_project_relative`; the frontend only sees absolute paths. A new column that names a
file uses both from the start.

| Data                            | Found by                  | After moving the folder                    |
| ------------------------------- | ------------------------- | ------------------------------------------ |
| Drawings and freeze frames      | Relative path of the clip | Works, except for clips outside the folder |
| Clips of annotations            | Relative path of the clip | Works                                      |
| The main video                  | Relative path             | Works, or is relinked if it lies outside   |
| AI tracking, calibration        | Relative path of the clip | Works, except for clips outside the folder |
| Playback copies                 | Full path of the clip     | Made again                                 |
| Frame indexes                   | Full path of the clip     | Made again                                 |
| Recent projects, order of clips | This computer             | Not copied                                 |

Telestration identifies a clip by `./` followed by its path inside the project, or by
its full path for external clips. Older calibration and AI records identified only by
filename stay in the database. Their source is ambiguous, so recalibrate and run tracking
again for those clips.

- Everything that reads `projects.video_path` must resolve it, also a query that does not
  go through `load_project`. The fused export is one: with an unresolved path it would find no frame index, go on with an even clock and be out of step, without an error.
- A stored absolute path can come from another system. Take its file name with
  `utils::path::absolute_path_file_name`; `Path::file_name` reads only the paths of the
  system it runs on.

Older projects still hold absolute paths. Opening a project converts those that lie in its
folder, for the drawings (`vfx::relativize_clip_keys`) and the main video
(`project::relativize_video_path`). If the clip of an annotation is no longer where its path says, it is looked for by name under `clips/` (`annotation::clip_location`). The main video is **never** looked for by name: names
like `match.mov` repeat, and a wrong video would shift every annotation without an error.

## Atomic writes

A file that something can read while it is written is written beside its place and then
renamed. Use `src-tauri/src/utils/fs.rs`:

| Function                       | For                                              |
| ------------------------------ | ------------------------------------------------ |
| `write_atomically`             | Writing a file: exports, JSON, CSV               |
| `copy_atomically`              | Copying over an existing file                    |
| `temporary_sibling`, `replace` | FFmpeg or another program writes the file itself |

```rust
crate::utils::fs::write_atomically(&dest, |writer| Ok(writer.write_all(bytes)?))?;
```

Do not write your own. The temporary name is unique, so two saves cannot mix. It is in the
same folder, so the rename works, and it keeps the extension, from which FFmpeg takes the
format. It is removed when something fails. `rename` replaces the old file on all three
systems, so nothing has to be moved away first.

## Preferences

`AppPreferences` in `src-tauri/src/types.rs` is the whole schema. To add a field:

1. Add it with `#[serde(default = …)]`, so that existing files still load, and to
   `Default`.
2. Check its value in `save_preferences` if only some are allowed.
3. Add it to the fallback in `preferencesQueryOptions` (`src/services/preferences.ts`).
4. Run `npm run rust:bindings`.

Save with `useUpdatePreferences()`. It takes only what changed and saves one change after
the other, so two quick changes do not undo each other.

## The two databases

SQLite and DuckDB are opened and published together, so that no command sees the databases
of two projects. See [rust-architecture.md](./rust-architecture.md). Opening the open
project again does nothing: the Code Window does it, and on Windows a second connection
would meet the file lock.

```rust
sqlite.with_conn(|conn| { /* read */ })?;
sqlite.with_conn_mut(|conn| { /* transaction */ })?;
```

Never open a project file with a connection of your own. Long jobs that write to DuckDB
take a `DuckDbWriteLease`, so that their rows cannot land in the next project. Database work
[blocks](./tauri-commands.md#where-a-command-runs).

Code that makes a set of rows again, such as AI tracking or an import, prepares the new rows
and swaps them in one transaction. If it fails, the old ones stay.

### SQLite migrations

`MIGRATIONS` in `src-tauri/src/db/sqlite.rs` is a numbered list. Each entry runs once, in its
own transaction.

- Never change an entry; add one.
- An entry with `ALTER TABLE … ADD COLUMN` also goes into `LEGACY_COLUMN_CHECKS`. Old
  databases can already have the column, and adding it again fails.
- For what SQLite cannot alter, create a new table, copy, drop the old one and rename.

`annotations.qualifiers` holds a JSON list of `{ "group": string | null, "text": string }` in
the order they were added; `NULL` means none. `annotations.team` is `home`, `away` or
`NULL`, and never a name: the club comes from the imported data. The column `tags` is no
longer used.

SQLite v25 stores pending live tag boundaries in `live_start_ms` and `live_end_ms`.
The clock includes previously recorded parts and excludes time offline. After the final
frame index loads, the app resolves these times to source frames and clears both columns
in one transaction. Reopening the project resumes a pending conversion. Ordinary file
tags and older tags without media times retain their frame numbers.

### DuckDB schema changes

On every open, `init_schema` in `src-tauri/src/db/duckdb.rs`

1. creates missing tables and columns,
2. rebuilds `provider_events` if it still has the old key, which DuckDB cannot change in
   place,
3. rebuilds `provider_tracking_frames` if it still has a primary key,
4. runs the numbered `MIGRATIONS`, as SQLite does. Do not use 1 or 2: real files have
   already recorded 2.

Steps 2 and 3 look at the table and not at a version number, because a number is only a
claim: a real project file already recorded version 2 while its table was unchanged. If a
skipped change would make files unusable, check the shape too.

Step 3 only makes a replacement faster, so if it fails the project opens anyway, a warning is
logged, and the next open tries again. The file does not get smaller: DuckDB keeps the freed
space for later imports.

Try a change on **copies** of real projects before you trust it; unit tests did not find that
case. This opens a copy through `init_schema`:

```bash
DBP_SYNC_APPLY=<copy> cargo test --release --lib sync_apply_to_copy -- --ignored --nocapture
```

A read-only connection cannot be migrated, and an older version of the app cannot open a
newer project file. For the tables, see [tracking-data.md](./tracking-data.md).

## Path Safety

A path from a window is untrusted. Check it with `src-tauri/src/utils/path.rs` first:

| Function               | When                                            |
| ---------------------- | ----------------------------------------------- |
| `validate_path`        | The file or folder must exist                   |
| `validate_parent_path` | It is about to be created                       |
| `resolve_within`       | It must stay inside one folder, as for a server |

Comparing the text is not enough: `root.join("../../etc/passwd")` still starts with `root`.

## Disk space

Check `utils::disk::available_bytes` before a large write, as the live capture and the
drawing export do. If the space cannot be read, it returns `u64::MAX` and the write goes on.
The check is for a clear message, not for safety.
