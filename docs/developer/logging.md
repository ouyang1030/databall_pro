# Logging

```rust
log::info!("Opened project {project_id}");
```

```typescript
import { logger } from '@/lib/logger'

logger.error('Failed to load annotations', { error })
```

| Level            | For                                         | In release builds |
| ---------------- | ------------------------------------------- | ----------------- |
| `trace`, `debug` | Details while developing                    | Console only      |
| `info`           | Milestones: a project opened, a job started | Yes               |
| `warn`           | Something failed and the app went on        | Yes               |
| `error`          | Something the user wanted did not happen    | Yes               |

## Where logs go

| Written by | Development                         | Release                                       |
| ---------- | ----------------------------------- | --------------------------------------------- |
| Rust       | Terminal, browser console, log file | The same, from `info`                         |
| Frontend   | Browser console                     | Browser console, and from `info` the log file |

The frontend reaches the file because the release workflow sets `VITE_ENABLE_LOGS`. A
release build without it logs nothing from the frontend.

The file is `DataballPro.log`:

- macOS: `~/Library/Logs/com.databallpro.app/`
- Windows: `%LocalAppData%\com.databallpro.app\logs\`
- Linux: `~/.local/share/com.databallpro.app/logs/`

## What must not be in the log

Users attach the file to bug reports, so **write it as if a stranger reads it**. Both
sides clean what they write:

| Side       | Where                                  | Removes                                                                                         |
| ---------- | -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Rust       | `src-tauri/src/utils/redact.rs`        | Credentials in URLs, signed query strings, headers, cookies and proxies in FFmpeg command lines |
| TypeScript | `redactForFile` in `src/lib/logger.ts` | The user's name in home folders, query strings of URLs                                          |

- In Rust, pass a URL or a command line through `utils::redact` yourself.
- In TypeScript, only the **context** is cleaned, not the message. Put paths and URLs
  there: `logger.info('Opened project', { path })`.
- Better, do not log them at all. Log the two fields you need, not the whole object:
  whole preferences and a whole `location.href` have put users' names into the file.
- `debug` does not reach the release file, but it does reach the console. Secrets do not
  belong there either.

Tests cover both sides. Extend them when a new kind of value needs cleaning.
