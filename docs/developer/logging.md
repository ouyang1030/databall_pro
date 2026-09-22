# Logging

Simple logging setup for both Rust backend and TypeScript frontend.

## Quick Start

### Rust (Backend)

```rust
log::info!("Application starting up");
log::debug!("Debug info: {}", some_value);
log::warn!("Something unexpected happened");
log::error!("Error occurred: {}", error);
```

### TypeScript (Frontend)

```typescript
import { logger } from '@/lib/logger'

logger.info('User action completed')
logger.debug('Debug data', { userId: 123, action: 'click' })
logger.warn('Performance warning')
logger.error('Request failed', { error: response.error })
```

## Configuration

### Rust Backend

- Uses `tauri-plugin-log` with standard Rust `log` crate
- **Development**: Debug level, logs to stdout + webview console
- **Production**: Info level, logs to stdout + app log directory
- Configuration in `src-tauri/src/lib.rs`

### TypeScript Frontend

- **Development**: All logs go to browser console
- **Production**: Console, **plus the platform log file** when the build sets
  `VITE_ENABLE_LOGS=true|1` — `src/lib/logger.ts` forwards every entry to
  `tauri-plugin-log`, i.e. to the same file the Rust side writes
  (Windows: `%AppData%\com.databallpro.app\logs\Databallpro.log`). Without the
  flag, a release build logs nothing at all.
- Logger utility at `src/lib/logger.ts`

## Log Levels

| Level   | When to Use            | Dev | Prod |
| ------- | ---------------------- | --- | ---- |
| `trace` | Most verbose debugging | ✅  | ❌   |
| `debug` | Development debugging  | ✅  | ❌   |
| `info`  | General information    | ✅  | ✅   |
| `warn`  | Warning conditions     | ✅  | ✅   |
| `error` | Error conditions       | ✅  | ✅   |

## Where Logs Appear

### Development

- **Rust**: Terminal (stdout) + Browser DevTools console (webview)
- **TypeScript**: Browser DevTools console

### Production

- **Rust**: Terminal (stdout) + log file in app log directory
- **TypeScript**: Browser DevTools console, and the same log file when the
  build was made with `VITE_ENABLE_LOGS`

Log directory locations vary by platform (e.g., `~/Library/Logs/` on macOS).

## Redaction contract

The log file outlives the session and users attach it to bug reports, so
**anything that reaches it is treated as something a stranger may read**. Both
ends write to that one file, and both must redact.

| Side       | Where                                  | What it covers                                                                                                            |
| ---------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Rust       | `src-tauri/src/utils/redact.rs`        | URL userinfo, `-headers` / `-cookies` / `-http_proxy` FFmpeg arguments, signed query strings, googlevideo path signatures |
| TypeScript | `redactForFile` in `src/lib/logger.ts` | home-directory prefixes (`/Users/<name>`, `/home/<name>`, `C:\Users\<name>` → `~`), URL query strings                     |

Rules:

- **A URL, a command line or a filesystem path never goes to a log untouched.**
  On the Rust side route it through `utils::redact`; on the frontend side the
  logger's own scrub runs on the forwarding path, and the console keeps the
  unredacted value for local debugging.
- **Prefer not logging the value at all.** The scrubs are a safety net, not a
  licence to log whole objects: log the two fields you need, not the whole
  preferences record or the whole `location.href`. Both of those were real
  leaks — they put the user's real name in the file through their home
  directory.
- `debug` and `trace` do not reach the file in release builds (the level filter
  in `lib.rs` stops them), so they are the right level for anything verbose —
  but they still reach the console, so secrets do not belong there either.
- Redaction is covered by tests on both sides (`redact.rs`'s unit tests and
  `src/lib/logger.test.ts`). Extend them when you add a new shape.

## Examples

### Rust Tauri Commands

```rust
#[tauri::command]
async fn save_data(data: MyData) -> Result<(), String> {
    log::info!("Saving data for user: {}", data.user_id);

    match save_to_disk(&data).await {
        Ok(_) => {
            log::info!("Data saved successfully");
            Ok(())
        }
        Err(e) => {
            log::error!("Failed to save data: {}", e);
            Err(format!("Save failed: {}", e))
        }
    }
}
```

### TypeScript React Components

```typescript
import { logger } from '@/lib/logger'

function MyComponent() {
  const handleClick = () => {
    logger.debug('Button clicked', { component: 'MyComponent' })

    try {
      performAction()
      logger.info('Action completed successfully')
    } catch (error) {
      logger.error('Action failed', { error })
    }
  }

  return <button onClick={handleClick}>Click me</button>
}
```

## Best Practices

1. **Use appropriate log levels** - Don't log everything as `info`
2. **Include context** - Add relevant data to help debugging
3. **Log errors with details** - Include error messages and context
4. **Keep messages concise** - But descriptive enough to be useful
5. **Use structured logging** - Include objects/context for complex data

See [error-handling.md](./error-handling.md) for patterns on when to log vs show errors to users.

## Production Considerations

- Rust logs go to the app's log directory (platform-specific location)
- No sensitive data should be logged (passwords, tokens, etc.)
- The plugin supports log rotation when files reach size limits
- Frontend logs stay in browser - not sent to backend by default
