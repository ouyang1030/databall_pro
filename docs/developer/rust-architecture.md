# Rust Architecture

> _Last reviewed: 2026-05-27. Refresh this header whenever you re-audit
> the module tree below against `src-tauri/src/`._

Module organization and patterns for the Tauri backend.

## Module Structure

```
src-tauri/src/
├── main.rs              # Entry point (just calls lib::run())
├── lib.rs               # App setup, plugins, startup logic
├── bindings.rs          # tauri-specta command registration
├── types.rs             # Shared types, constants, validation
├── error/               # AppError + AppResult
├── http.rs              # Shared local-HTTP serving (both local servers)
├── parsers/             # CSV / JSON tracking-data importers
├── models/              # Domain types (TrackingFrame, GapInterval, ...)
├── sidecar/             # AI sidecar process manager + IPC protocol
│   ├── mod.rs
│   ├── ipc.rs
│   ├── protocol.rs
│   └── queue.rs
├── commands/            # Command handlers by domain
│   ├── mod.rs
│   ├── ai_tracking.rs
│   ├── annotation.rs
│   ├── blocking.rs      # async-runtime → blocking-pool handoff
│   ├── burn_in.rs
│   ├── code_window.rs
│   ├── export.rs
│   ├── field_calibration.rs / # geometry/ submodule
│   ├── gaps.rs
│   ├── live.rs / # pid/hls_server/devices/ffmpeg submodules
│   ├── notifications.rs
│   ├── preferences.rs
│   ├── project.rs
│   ├── quick_pane.rs
│   ├── recovery.rs
│   ├── scope.rs         # runtime asset/fs scope grants
│   ├── tracking.rs
│   ├── vfx.rs
│   └── video.rs
├── db/                  # DuckDB (analytics) + SQLite (metadata)
│   ├── duckdb.rs        # core + connect / schema / inserts
│   ├── frames.rs        # extension impl — single-frame + bulk reads
│   ├── gaps.rs          # extension impl — gap persistence
│   ├── metrics.rs       # extension impl — physical-metric queries
│   ├── tracking.rs      # extension impl — AI tracking persistence
│   └── sqlite.rs
└── utils/               # Path validation, URL redaction, etc.
    ├── path.rs
    └── redact.rs
```

### The two local HTTP servers

The app runs two loopback servers: `commands::video`'s media server, which
streams project videos to the webview, and `commands::live::hls_server`, which
serves the live-capture preview. They were written separately and drifted —
same request parsing, same token check, same Range logic, but only one of them
confined the served path correctly, and the other's guard
(`dir.join(p).starts_with(dir)`) was lexical and therefore no guard at all.

Everything shared now lives in `src/http.rs`: request parsing (which reads
until the head is complete rather than trusting one `read()`), the token
check, CORS, content-type lookup, Range replies and the accept loop. Each
server keeps only its own routing and path policy — `validate_path` for the
media server's absolute, user-chosen files, `resolve_within` for the HLS
server's confinement to a serving directory. **A third local server should
extend `http.rs`, not copy either handler.**

Large command files (`live.rs`, `field_calibration.rs`) have been split
into sibling submodules under directories of the same name — see Rust
2021's `foo.rs` + `foo/bar.rs` co-existence rule. The `db/` directory
uses the `pub(super)` inner-field pattern so multiple `impl DuckDb`
blocks across files can share state without routing through
`with_conn`.

## Adding New Commands

### 1. Create or update a command module

```rust
// src-tauri/src/commands/my_feature.rs
use tauri::AppHandle;

/// Brief description of what this command does.
#[tauri::command]
#[specta::specta]
pub fn my_command(app: AppHandle, input: String) -> Result<String, String> {
    // Implementation
    Ok(format!("Processed: {input}"))
}
```

### 2. Export from commands/mod.rs

```rust
pub mod my_feature;
```

### 3. Register in bindings.rs

```rust
pub fn generate_bindings() -> Builder<tauri::Wry> {
    use crate::commands::{my_feature, /* ... */};

    Builder::<tauri::Wry>::new().commands(collect_commands![
        my_feature::my_command,
        // ... other commands
    ])
}
```

### 4. Regenerate TypeScript bindings

```bash
npm run rust:bindings
```

## Type Patterns

### Shared Types (types.rs)

Types shared between commands go in `types.rs`:

```rust
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
pub struct MyData {
    pub field: String,
}
```

**Note:** `#[derive(Type)]` from specta is required for TypeScript generation.

### Error Types

Use typed enums for errors the frontend needs to handle:

```rust
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type")]
pub enum MyError {
    NotFound,
    ValidationError { message: String },
    IoError { message: String },
}
```

The `#[serde(tag = "type")]` makes errors easy to match in TypeScript:

```typescript
if (error.type === 'ValidationError') {
  console.log(error.message)
}
```

### Validation Functions

Keep validation in `types.rs` for reuse:

```rust
pub fn validate_input(input: &str) -> Result<(), String> {
    if input.is_empty() {
        return Err("Input cannot be empty".to_string());
    }
    Ok(())
}
```

## Platform-Specific Code

Use conditional compilation for platform-specific behavior:

```rust
#[cfg(target_os = "macos")]
fn macos_specific() { /* ... */ }

#[cfg(desktop)]
fn desktop_only() { /* ... */ }

#[cfg(not(target_os = "linux"))]
fn non_linux() { /* ... */ }
```

Platform utilities live in `utils/platform.rs`.

## Plugin Registration (lib.rs)

Plugins are registered in `lib.rs` during app setup:

```rust
// Desktop-only plugins
#[cfg(desktop)]
{
    app_builder = app_builder.plugin(tauri_plugin_window_state::Builder::new().build());
}

// All platforms
app_builder = app_builder
    .plugin(tauri_plugin_fs::init())
    .plugin(tauri_plugin_dialog::init())
```

**Order matters:** Single-instance plugin must be registered first.

## Conventions

| Pattern           | Example                                                       |
| ----------------- | ------------------------------------------------------------- |
| Command naming    | `snake_case` (`load_preferences`, not `loadPreferences`)      |
| Error returns     | `Result<T, String>` for simple errors, typed enum for complex |
| Logging           | Use `log::info!`, `log::debug!`, etc.                         |
| String formatting | `format!("{variable}")` not `format!("{}", variable)`         |
| App handle        | Pass `AppHandle` not `Window` when possible                   |

## Expanding This Architecture

When adding new features:

1. **New command domain?** Create new file in `commands/`
2. **New shared types?** Add to `types.rs`
3. **Platform-specific utils?** Add to `utils/platform.rs`
4. **New plugin?** Register in `lib.rs` setup
