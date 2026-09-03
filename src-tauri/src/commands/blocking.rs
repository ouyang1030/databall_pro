//! The async-runtime boundary for blocking command bodies.
//!
//! Tauri v2 runs `async fn` commands on a tokio task and non-async commands on
//! the **main** thread, so a command that queries DuckDB must stay `async fn`
//! — but the body then parks a tokio worker for the whole query. Two analysis
//! dialogs opened during playback are enough to hold several workers for
//! seconds each, and every other command and `emit` queues behind them with no
//! error to trace it by.
//!
//! [`run`] moves that body onto the blocking pool instead. The database lives
//! in Tauri's managed state rather than in a clonable handle, so the closure
//! takes an [`AppHandle`] and resolves the state on the blocking thread —
//! `State<'_, _>` borrows the invocation and cannot cross the boundary.
//!
//! The rule for new commands is in `docs/developer/tauri-commands.md`.

use crate::error::{AppError, AppResult};
use tauri::{AppHandle, Manager};

/// Run `work` on the blocking pool with access to the app's managed state.
///
/// ```ignore
/// #[tauri::command]
/// #[specta::specta]
/// pub async fn load_tracked_players(
///     app: AppHandle,
///     project_id: String,
/// ) -> AppResult<Vec<TrackedPlayer>> {
///     blocking::run(app, move |app| {
///         app.state::<DuckDb>().tracked_players(&project_id)
///     })
///     .await
/// }
/// ```
pub async fn run<T, F>(app: AppHandle, work: F) -> AppResult<T>
where
    F: FnOnce(&AppHandle) -> AppResult<T> + Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || work(&app))
        .await
        // A panic in a query would otherwise surface as a silent hang: the
        // JoinError is the only trace of it, so it becomes the command's error.
        .map_err(|error| AppError::Internal(format!("Database task failed: {error}")))?
}

/// Shorthand for the common case: one piece of managed state, one call.
///
/// `blocking::with(app, |db: &DuckDb| db.tracked_players(&project_id))`
pub async fn with<S, T, F>(app: AppHandle, work: F) -> AppResult<T>
where
    S: Send + Sync + 'static,
    F: FnOnce(&S) -> AppResult<T> + Send + 'static,
    T: Send + 'static,
{
    // `State::inner` hands back a reference tied to the app, not to the
    // temporary guard, so the borrow outlives this statement.
    run(app, move |app| work(app.state::<S>().inner())).await
}
