//! Each blocking worker owns and reaps its child. Window handlers only signal it.
use std::collections::HashMap;
use std::io::{self, Read};
use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use crate::error::{AppError, AppResult};

// Cmd+Q can bypass Tauri shutdown. The vendored tao delegate may touch only
// atomics here, so workers poll this flag even while FFmpeg is silent.
#[cfg(target_os = "macos")]
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
#[cfg(target_os = "macos")]
#[no_mangle]
pub static DBP_EXPORT_SHUTDOWN: AtomicBool = AtomicBool::new(false);
#[cfg(target_os = "macos")]
#[no_mangle]
pub static DBP_EXPORT_WORKERS: AtomicUsize = AtomicUsize::new(0);

fn quitting() -> bool {
    #[cfg(target_os = "macos")]
    return DBP_EXPORT_SHUTDOWN.load(Ordering::SeqCst);
    #[cfg(not(target_os = "macos"))]
    false
}

#[derive(Default, Clone)]
pub struct VideoExports(Arc<Mutex<Registry>>);

#[derive(Default)]
struct Registry {
    closing: bool,
    jobs: HashMap<String, Arc<Job>>,
}

pub(super) struct Registration {
    registry: VideoExports,
    id: String,
    pub job: Arc<Job>,
}

impl Drop for Registration {
    fn drop(&mut self) {
        self.registry.lock().jobs.remove(&self.id);
        #[cfg(target_os = "macos")]
        DBP_EXPORT_WORKERS.fetch_sub(1, Ordering::SeqCst);
    }
}

impl VideoExports {
    fn lock(&self) -> std::sync::MutexGuard<'_, Registry> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub(super) fn start(&self, owner: &str, id: &str) -> AppResult<Registration> {
        let mut registry = self.lock();
        if registry.closing || quitting() {
            return Err(cancelled());
        }
        if registry.jobs.contains_key(id) {
            return Err(AppError::Validation("Duplicate video export ID".into()));
        }
        let job = Arc::new(Job {
            owner: owner.to_owned(),
            ..Job::default()
        });
        registry.jobs.insert(id.to_owned(), job.clone());
        #[cfg(target_os = "macos")]
        DBP_EXPORT_WORKERS.fetch_add(1, Ordering::SeqCst);
        Ok(Registration {
            registry: self.clone(),
            id: id.to_owned(),
            job,
        })
    }

    pub(super) fn stop(&self, owner: &str, id: &str) {
        let registry = self.lock();
        if let Some(job) = registry.jobs.get(id).filter(|job| job.owner == owner) {
            job.stop_after_range();
        }
    }

    pub(crate) fn abort_for_window(&self, owner: &str) {
        let registry = self.lock();
        for job in registry.jobs.values().filter(|job| job.owner == owner) {
            job.abort();
        }
    }

    pub(crate) fn shutdown(&self) {
        {
            let mut registry = self.lock();
            if registry.closing {
                return;
            }
            registry.closing = true;
            for job in registry.jobs.values() {
                job.abort();
            }
        }
        // Allow workers to reap and clean up before the runtime disappears.
        for _ in 0..100 {
            if self.lock().jobs.is_empty() {
                return;
            }
            thread::sleep(Duration::from_millis(10));
        }
        log::warn!("Timed out waiting for video exports to end");
    }
}

#[derive(Default, PartialEq)]
enum Stop {
    #[default]
    Running,
    AfterRange,
    Aborted,
}

#[derive(Default)]
pub(super) struct Job {
    owner: String,
    stop: Mutex<Stop>,
}

fn cancelled() -> AppError {
    AppError::Cancelled("Video export was stopped".into())
}

impl Job {
    pub(super) fn stop_after_range(&self) {
        let mut stop = self.stop.lock().unwrap_or_else(|e| e.into_inner());
        if *stop == Stop::Running {
            *stop = Stop::AfterRange;
        }
    }

    fn abort(&self) {
        *self.stop.lock().unwrap_or_else(|e| e.into_inner()) = Stop::Aborted;
    }

    fn aborted(&self) -> bool {
        quitting() || *self.stop.lock().unwrap_or_else(|e| e.into_inner()) == Stop::Aborted
    }

    pub(super) fn stopped(&self) -> bool {
        quitting() || *self.stop.lock().unwrap_or_else(|e| e.into_inner()) != Stop::Running
    }

    pub(super) fn check(&self) -> AppResult<()> {
        if self.stopped() {
            Err(cancelled())
        } else {
            Ok(())
        }
    }

    pub(super) fn publish(&self, staged: &Path, output: &Path) -> AppResult<()> {
        // Keep the cancellation check and the final rename indivisible.
        let stop = self.stop.lock().unwrap_or_else(|e| e.into_inner());
        if *stop != Stop::Running || quitting() {
            return Err(cancelled());
        }
        crate::utils::fs::replace(staged, output)
    }

    /// All range commands write media to files and diagnostics to stderr.
    /// Drain the pipe concurrently so a full buffer cannot stall cancellation.
    pub(super) fn output(&self, command: &mut Command) -> io::Result<Output> {
        if self.aborted() {
            return Err(io::ErrorKind::Interrupted.into());
        }
        let mut child = command
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()?;
        crate::utils::process::tie_child_to_host(&child);
        let mut pipe = child.stderr.take().expect("piped stderr");
        let terminate = |child: &mut std::process::Child| {
            let _ = child.kill();
            let _ = child.wait();
        };
        let reader = thread::Builder::new()
            .spawn(move || {
                let mut stderr = Vec::new();
                pipe.read_to_end(&mut stderr)?;
                Ok::<_, io::Error>(stderr)
            })
            .inspect_err(|_| terminate(&mut child))?;
        let status = loop {
            if self.aborted() {
                break Err(io::ErrorKind::Interrupted.into());
            }
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) => thread::sleep(Duration::from_millis(10)),
                Err(error) => break Err(error),
            }
        };
        if status.is_err() {
            terminate(&mut child);
        }
        let stderr = reader
            .join()
            .map_err(|_| io::Error::other("FFmpeg stderr reader panicked"))??;
        Ok(Output {
            status: status?,
            stdout: Vec::new(),
            stderr,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stops_are_independent_and_only_the_owner_can_stop_a_job() {
        let exports = VideoExports::default();
        let a = exports.start("main", "a").unwrap();
        let b = exports.start("main", "b").unwrap();
        let c = exports.start("other", "c").unwrap();
        assert!(exports.start("other", "a").is_err());
        exports.stop("other", "a");
        assert!(!a.job.stopped());
        exports.stop("main", "a");
        assert!(!b.job.stopped());
        exports.stop("main", "b");
        for job in [&a.job, &b.job] {
            assert!(job.stopped());
            assert!(!job.aborted());
        }
        exports.abort_for_window("main");
        exports.abort_for_window("main");
        exports.stop("main", "a");
        assert!(a.job.aborted() && b.job.aborted());
        assert!(!c.job.stopped());
        drop(a);
        let reopened = exports.start("main", "a").unwrap();
        assert!(!reopened.job.stopped());
        drop((reopened, b, c));
        assert!(exports.lock().jobs.is_empty());
    }

    // Exercise the real child runner on all release platforms, including
    // Windows where the shell-based partial-file tests cannot run.
    fn interrupt_ffmpeg(stop: impl FnOnce(&VideoExports)) {
        let ffmpeg = crate::commands::ffmpeg_runtime::get_ffmpeg_path().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let progress = dir.path().join("progress");
        let exports = VideoExports::default();
        let registration = exports.start("main", "active").unwrap();
        let mut command = crate::utils::process::tied_command(ffmpeg);
        command.args(["-progress"]).arg(&progress).args([
            "-re",
            "-f",
            "lavfi",
            "-i",
            "color=s=32x32:r=10:d=15",
            "-f",
            "null",
            "-",
        ]);
        let worker = thread::spawn(move || registration.job.output(&mut command));
        let start = std::time::Instant::now();
        while !progress.exists()
            && !worker.is_finished()
            && start.elapsed() < Duration::from_secs(5)
        {
            thread::sleep(Duration::from_millis(10));
        }
        let started = progress.exists();
        let before_stop = std::time::Instant::now();
        stop(&exports);
        let result = worker.join().unwrap();
        assert!(started, "FFmpeg did not start: {result:?}");
        assert_eq!(result.unwrap_err().kind(), io::ErrorKind::Interrupted);
        assert!(before_stop.elapsed() < Duration::from_secs(3));
        assert!(exports.lock().jobs.is_empty());
        assert!(exports.start("main", "late").is_err());
    }

    #[test]
    fn application_exit_interrupts_a_running_ffmpeg() {
        interrupt_ffmpeg(VideoExports::shutdown);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn macos_quit_signal_interrupts_a_running_ffmpeg() {
        // AppKit sets a process-wide flag that must never leak to other tests.
        const CHILD: &str = "DBP_TEST_MACOS_QUIT";
        if std::env::var_os(CHILD).is_none() {
            let result = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", thread::current().name().unwrap()])
                .env(CHILD, "1")
                .output()
                .unwrap();
            assert!(
                result.status.success()
                    && String::from_utf8_lossy(&result.stdout).contains("1 passed"),
                "{result:?}"
            );
            return;
        }
        interrupt_ffmpeg(|_| {
            assert_eq!(DBP_EXPORT_WORKERS.load(Ordering::SeqCst), 1);
            DBP_EXPORT_SHUTDOWN.store(true, Ordering::SeqCst);
        });
        assert_eq!(DBP_EXPORT_WORKERS.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn stopping_after_ffmpeg_finishes_still_blocks_the_rename() {
        let dir = tempfile::tempdir().unwrap();
        let output = dir.path().join("export.mp4");
        let staged = dir.path().join("staged.mp4");
        std::fs::write(&output, b"old").unwrap();
        std::fs::write(&staged, b"new").unwrap();
        let job = Job::default();
        job.stop_after_range();
        assert!(matches!(
            job.publish(&staged, &output),
            Err(AppError::Cancelled(_))
        ));
        assert_eq!(std::fs::read(&output).unwrap(), b"old");
    }
}
