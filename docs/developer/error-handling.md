# Error Handling

## From Rust to the interface

Commands return `AppResult<T>` (`src-tauri/src/error/mod.rs`). The frontend receives
an error as `{ type, message }`:

```rust
pub async fn my_command(app: AppHandle, id: String) -> AppResult<MyType> {
    // `?` converts IO, SQLite, JSON and CSV errors
    blocking::with(app, move |db: &SqliteDb| db.read(&id)).await
}
```

If no variant fits, add one to `AppError` instead of a new error type. The two
preferences commands and `send_native_notification` are older and return `String`
errors.

## In TypeScript

| Situation                                 | Do                                                                       |
| ----------------------------------------- | ------------------------------------------------------------------------ |
| Store action, event handler               | Check `result.status`, log the error, show a translated toast, return    |
| Several steps under one `try/catch`       | `throw new Error(result.error.message)` and handle it once               |
| The reaction depends on the kind of error | Compare `result.error.type`, for example `'Cancelled'`                   |
| Something optional at startup             | Log a warning and use the default, as `src/services/preferences.ts` does |

```typescript
const result = await commands.updateProjectMetadata(/* … */)
if (result.status === 'error') {
  logger.error('Save failed', { error: result.error })
  toast.error(
    t('projectSettings.saveFailed', { message: result.error.message })
  )
  return
}
```

There is no helper that unwraps a result.

An error boundary catches only errors while rendering, never a rejected command or an
error in an event handler. Handle those where they happen.

## Who sees what

Rust logs the technical details and returns a short message. TypeScript logs with
`logger.error` and shows a translated text. Keep paths and URLs out of messages; see
[logging.md](./logging.md).
