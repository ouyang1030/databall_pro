//! AI sidecar process management.

pub mod ipc;
pub mod protocol;
pub mod queue;

use crate::error::{AppError, AppResult};
use ipc::{read_frame, write_frame};
use protocol::{SidecarMessage, SIDECAR_PROTOCOL_VERSION};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use tauri::Manager;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStderr, ChildStdin, Command};
use tokio::sync::{broadcast, mpsc};
use tokio::time::{timeout, Duration};

const WRITER_QUEUE_CAPACITY: usize = 64;
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(8);
const SIDECAR_BINARY_RESOURCE: &str = "binaries/ai-sidecar";

#[no_mangle]
pub static DBP_AI_SIDECAR_PID: AtomicI32 = AtomicI32::new(0);

#[cfg(unix)]
extern "C" fn kill_sidecar_on_exit() {
    let pid = DBP_AI_SIDECAR_PID.swap(0, Ordering::SeqCst);
    if pid > 0 {
        unsafe {
            libc::kill(pid, libc::SIGTERM);
        }
    }
}

pub fn install_exit_handler() {
    #[cfg(unix)]
    unsafe {
        libc::atexit(kill_sidecar_on_exit);
    }
}

struct SidecarState {
    child: Arc<Mutex<Child>>,
    tx: mpsc::Sender<SidecarMessage>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SidecarLaunchConfig {
    Binary(PathBuf),
    PythonModule {
        python: PathBuf,
        module_dir: PathBuf,
    },
}

pub struct SidecarManager {
    /// Arc'd so the reader/writer tasks spawned in `start()` can clone a
    /// handle and reset the state when the sidecar process dies — without
    /// that, a crashed sidecar leaves stale `Some(SidecarState)` here,
    /// short-circuits future `start()` calls, and every subsequent
    /// `try_send` immediately returns `Closed`. Until the user restarts
    /// the whole app.
    inner: Arc<Mutex<Option<SidecarState>>>,
    event_tx: broadcast::Sender<SidecarMessage>,
    pub queue: queue::SidecarJobQueue,
}

fn lock<'a, T>(m: &'a Mutex<T>, label: &str) -> AppResult<MutexGuard<'a, T>> {
    m.lock().map_err(|e: PoisonError<MutexGuard<'a, T>>| {
        AppError::Internal(format!("Lock poisoned ({label}): {e}"))
    })
}

impl SidecarManager {
    pub fn new() -> Self {
        let (event_tx, _) = broadcast::channel(256);
        Self {
            inner: Arc::new(Mutex::new(None)),
            event_tx,
            queue: queue::SidecarJobQueue::new(),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<SidecarMessage> {
        self.event_tx.subscribe()
    }

    pub async fn start(&self, app: &tauri::AppHandle) -> AppResult<()> {
        if self
            .inner
            .lock()
            .map_err(|e| AppError::Internal(format!("Lock poisoned (ai sidecar state): {e}")))?
            .is_some()
        {
            return Ok(());
        }

        let launch_config = resolve_sidecar_launch_config(app)?;
        let mut command = build_sidecar_command(&launch_config);
        configure_sidecar_environment(&mut command);

        let mut child = command
            .spawn()
            .map_err(|e| AppError::Sidecar(format!("Failed to spawn AI sidecar: {e}")))?;
        if let Some(pid) = child.id() {
            DBP_AI_SIDECAR_PID.store(pid as i32, Ordering::SeqCst);
        }

        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| AppError::Sidecar("AI sidecar stdin unavailable".into()))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AppError::Sidecar("AI sidecar stdout unavailable".into()))?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| AppError::Sidecar("AI sidecar stderr unavailable".into()))?;
        let (tx, rx) = mpsc::channel(WRITER_QUEUE_CAPACITY);
        let event_tx = self.event_tx.clone();
        tokio::spawn(writer_loop(rx, stdin));
        tokio::spawn(async move {
            if let Err(e) = reader_loop(stdout, event_tx).await {
                // Surface decode/IO errors loudly. Previously this was
                // swallowed via `let _ = ...`, which meant Python schema
                // mismatches silently closed the channel and the only
                // symptom was a BrokenPipeError on the Python side.
                log::error!("AI sidecar reader loop exited with error: {e}");
            } else {
                log::info!("AI sidecar reader loop exited cleanly (EOF)");
            }
        });
        // Drain stderr — Python sidecar logs + crash traces land here.
        // Without an active reader the pipe buffer fills (~64 KB) and the
        // child blocks on write, which we observed as "channel closed".
        tokio::spawn(stderr_loop(stderr));

        let child = Arc::new(Mutex::new(child));
        *lock(&self.inner, "ai sidecar state")? = Some(SidecarState { child, tx });

        self.handshake(app.package_info().version.to_string()).await
    }

    pub async fn send(&self, msg: SidecarMessage) -> AppResult<()> {
        let tx = {
            let guard = self.inner.lock().map_err(|e| {
                AppError::Internal(format!("Lock poisoned (ai sidecar state): {e}"))
            })?;
            guard
                .as_ref()
                .map(|state| state.tx.clone())
                .ok_or_else(|| AppError::Sidecar("AI sidecar is not running".into()))?
        };
        tx.try_send(msg)
            .map_err(|e| AppError::SidecarBackpressure(format!("AI sidecar send queue full: {e}")))
    }

    pub fn force_stop(&self) {
        reset_inner_after_exit(&self.inner, "force_stop");
    }

    async fn handshake(&self, main_version: String) -> AppResult<()> {
        let mut events = self.subscribe();
        self.send(SidecarMessage::Handshake {
            main_version,
            protocol_version: SIDECAR_PROTOCOL_VERSION.into(),
        })
        .await?;

        let result = timeout(HANDSHAKE_TIMEOUT, async move {
            loop {
                match events.recv().await {
                    Ok(SidecarMessage::HandshakeAck {
                        protocol_version, ..
                    }) if protocol_version == SIDECAR_PROTOCOL_VERSION => return Ok(()),
                    Ok(SidecarMessage::HandshakeAck {
                        protocol_version, ..
                    }) => {
                        return Err(AppError::Validation(format!(
                            "AI sidecar protocol mismatch: expected {SIDECAR_PROTOCOL_VERSION}, got {protocol_version}"
                        )));
                    }
                    Ok(SidecarMessage::Error { message, .. }) => {
                        return Err(AppError::Sidecar(message));
                    }
                    Ok(_) => {}
                    Err(e) => return Err(AppError::SidecarProtocol(format!("{e}"))),
                }
            }
        })
        .await
        .map_err(|_| AppError::Sidecar("AI sidecar handshake timed out".into()))?;
        result
    }
}

impl Default for SidecarManager {
    fn default() -> Self {
        Self::new()
    }
}

async fn writer_loop(mut rx: mpsc::Receiver<SidecarMessage>, mut stdin: ChildStdin) {
    while let Some(msg) = rx.recv().await {
        if let Err(e) = write_frame(&mut stdin, &msg).await {
            log::error!("AI sidecar writer loop failed: {e}");
            break;
        }
    }
}

/// Reset SidecarManager state after a reader/writer task exits. Called
/// from both tasks (whichever observes the death first wins; the second
/// call is a no-op because `take()` already cleared the state). Without
/// this, a crashed sidecar leaves `inner = Some(_)`, future `start()`
/// short-circuits, and every send returns `Closed`.
fn reset_inner_after_exit(inner: &Arc<Mutex<Option<SidecarState>>>, label: &str) {
    let Ok(mut guard) = inner.lock() else {
        return;
    };
    if let Some(state) = guard.take() {
        if let Ok(mut child) = state.child.lock() {
            let _ = child.start_kill();
        }
        DBP_AI_SIDECAR_PID.store(0, Ordering::SeqCst);
        log::info!("AI sidecar state cleared by {label}; next start() will respawn");
    }
}

async fn reader_loop<R>(mut stdout: R, event_tx: broadcast::Sender<SidecarMessage>) -> AppResult<()>
where
    R: tokio::io::AsyncRead + Unpin,
{
    // A single malformed frame must NOT tear down the whole channel: that would
    // make every in-flight and future command time out (e.g. an auto-calibration
    // that the sidecar actually answered). Stray non-frame bytes on stdout — a
    // cold CoreML/ORT compile, a coincidental MAGIC — produce a recoverable
    // `SidecarProtocol` error after read_frame has already consumed the bad frame
    // / resynced on MAGIC, so we log and keep reading. Only IO errors (the pipe
    // closed → sidecar gone) end the loop. A run of consecutive failures means
    // the stream is hopelessly desynced, so we give up rather than hot-loop.
    const MAX_CONSECUTIVE_BAD_FRAMES: u32 = 64;
    let mut consecutive_bad = 0_u32;
    loop {
        match read_frame::<_, SidecarMessage>(&mut stdout).await {
            Ok(msg) => {
                consecutive_bad = 0;
                let _ = event_tx.send(msg);
            }
            Err(AppError::SidecarProtocol(e)) => {
                consecutive_bad += 1;
                log::warn!(
                    "AI sidecar: skipping malformed frame ({consecutive_bad}/{MAX_CONSECUTIVE_BAD_FRAMES}): {e}"
                );
                if consecutive_bad >= MAX_CONSECUTIVE_BAD_FRAMES {
                    return Err(AppError::SidecarProtocol(format!(
                        "sidecar stream unrecoverable after {consecutive_bad} consecutive bad frames"
                    )));
                }
            }
            Err(e) => return Err(e),
        }
    }
}

async fn stderr_loop(stderr: ChildStderr) {
    let mut lines = BufReader::new(stderr).lines();
    loop {
        match lines.next_line().await {
            Ok(Some(line)) => log::warn!("[ai-sidecar stderr] {line}"),
            Ok(None) => break, // child exited / stderr closed
            Err(e) => {
                log::warn!("[ai-sidecar stderr] read error: {e}");
                break;
            }
        }
    }
}

fn build_sidecar_command(config: &SidecarLaunchConfig) -> Command {
    match config {
        SidecarLaunchConfig::Binary(path) => Command::new(path),
        SidecarLaunchConfig::PythonModule { python, module_dir } => {
            let mut command = Command::new(python);
            command
                .arg("-m")
                .arg("databallpro_ai.main")
                .current_dir(module_dir)
                .env("PYTHONPATH", prepend_pythonpath(module_dir));
            command
        }
    }
}

fn configure_sidecar_environment(command: &mut Command) {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("DATABALLPRO_PARENT_PID", std::process::id().to_string())
        .env("ORT_LOGGING_LEVEL", "3")
        .env("ORT_DISABLE_ALL_BANNERS", "1")
        .env("OMP_NUM_THREADS", "1")
        .env("MKL_DISABLE_FAST_MM", "1")
        .env("OPENCV_LOG_LEVEL", "ERROR")
        .env("OPENCV_VIDEOIO_DEBUG", "0")
        .env("AV_LOG_LEVEL", "error")
        .env("PYTHONUNBUFFERED", "1");
}

fn prepend_pythonpath(module_dir: &Path) -> OsString {
    let mut paths = vec![module_dir.to_path_buf()];
    if let Some(existing) = std::env::var_os("PYTHONPATH") {
        paths.extend(std::env::split_paths(&existing));
    }
    std::env::join_paths(paths).unwrap_or_else(|_| module_dir.as_os_str().to_os_string())
}

fn resolve_sidecar_launch_config(app: &tauri::AppHandle) -> AppResult<SidecarLaunchConfig> {
    if let Ok(path) = std::env::var("DATABALLPRO_AI_SIDECAR") {
        return Ok(SidecarLaunchConfig::Binary(PathBuf::from(path)));
    }

    if let Ok(module_dir) = std::env::var("DATABALLPRO_AI_SIDECAR_MODULE_DIR") {
        let python = std::env::var("DATABALLPRO_AI_SIDECAR_PYTHON")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("python3"));
        return Ok(SidecarLaunchConfig::PythonModule {
            python,
            module_dir: PathBuf::from(module_dir),
        });
    }

    app.path()
        .resolve(
            SIDECAR_BINARY_RESOURCE,
            tauri::path::BaseDirectory::Resource,
        )
        .map(SidecarLaunchConfig::Binary)
        .map_err(|e| AppError::Sidecar(format!("Failed to resolve AI sidecar binary: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manager_force_stop_is_idempotent() {
        let manager = SidecarManager::new();
        manager.force_stop();
        manager.force_stop();
    }

    #[test]
    fn pythonpath_prepends_module_dir() {
        let module_dir = PathBuf::from("/tmp/databallpro-ai");
        let value = prepend_pythonpath(&module_dir);
        let paths: Vec<_> = std::env::split_paths(&value).collect();
        assert_eq!(paths.first(), Some(&module_dir));
    }
}
