# Error Handling

Patterns for consistent error handling across Rust and TypeScript.

## Error Propagation Flow

```
Rust Command (Result<T, E>) → tauri-specta → TypeScript discriminated union → Zustand Store / UI
```

Rust `Result<T, E>` types become TypeScript discriminated unions:

```typescript
type Result<T, E> = { status: 'ok'; data: T } | { status: 'error'; error: E }
```

## Rust Error Types

### Simple Commands

For commands with one failure mode, use `String` errors:

```rust
#[tauri::command]
#[specta::specta]
pub async fn simple_operation() -> Result<Data, String> {
    do_work().map_err(|e| format!("Operation failed: {e}"))
}
```

### Production Commands

For commands with multiple failure modes, use structured error enums:

```rust
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "type")]  // Creates TypeScript discriminated union
pub enum MyError {
    NotFound,
    ValidationError { message: String },
    IoError { message: String },
}

impl std::fmt::Display for MyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            MyError::NotFound => write!(f, "Not found"),
            MyError::ValidationError { message } => write!(f, "{message}"),
            MyError::IoError { message } => write!(f, "IO error: {message}"),
        }
    }
}

#[tauri::command]
#[specta::specta]
pub async fn production_operation() -> Result<Data, MyError> {
    // ...
}
```

TypeScript receives:

```typescript
type MyError =
  | { type: 'NotFound' }
  | { type: 'ValidationError'; message: string }
  | { type: 'IoError'; message: string }
```

## TypeScript Error Handling

### Pattern 1: Explicit Result Handling (Standard across Stores & UI)

Zustand stores and UI event handlers check `result.status` directly:

```typescript
const handleSave = async () => {
  const result = await commands.updateProjectMetadata(
    projectDir,
    author,
    description,
    keywords
  )
  if (result.status === 'error') {
    logger.error('Save failed', { error: result.error })
    toast.error(
      t('projectSettings.saveFailed', { message: result.error.message })
    )
    return
  }
  toast.success(t('projectSettings.saved'))
}
```

### Pattern 2: `unwrapResult` (Boundary Propagation / Preferences Query)

Use `unwrapResult` only when throwing into an outer `try/catch` or in `src/services/preferences.ts` (the sole TanStack Query module in this app — do not introduce new `useQuery` hooks for project data; see [state-management.md](./state-management.md)):

```typescript
// Inside src/services/preferences.ts only
const { data } = useQuery({
  queryKey: ['preferences'],
  queryFn: async () => unwrapResult(await commands.loadPreferences()),
})
```

### Pattern 3: Graceful Degradation

For non-critical startup or optional reads, log a warning and fall back cleanly:

```typescript
const result = await commands.loadPreferences()
if (result.status === 'error') {
  logger.warn('Failed to load preferences, using defaults', {
    error: result.error,
  })
  return defaultPreferences
}
return result.data
```

## User-Facing vs Technical Errors

- **Rust**: Log technical context (`log::error!("Failed to read {path}: {e}")`) and return a clean error variant or message to the frontend.
- **TypeScript**: Record diagnostics via `logger.error(...)` and show localized feedback via `toast.error(t(...))`.

## React Error Boundaries

Error boundaries catch synchronous render errors only — never async command promises or event handlers. Always handle `Result` explicitly on async IPC paths.

## Quick Reference

| Scenario                       | Rust Error Type          | TypeScript Pattern               | User Feedback                   |
| ------------------------------ | ------------------------ | -------------------------------- | ------------------------------- |
| Simple command                 | `String`                 | `if (result.status === 'error')` | Localized toast                 |
| Multiple failure modes         | Tagged enum (`AppError`) | Switch on `result.error.type`    | Context-specific UI / toast     |
| Optional / startup read        | Either                   | Log warning + default fallback   | Silent fallback                 |
| Preferences (`preferences.ts`) | `String`                 | `unwrapResult` in `useQuery`     | Query error boundary / fallback |

See also: [tauri-commands.md](./tauri-commands.md) and [logging.md](./logging.md).
