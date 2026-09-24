//! Signal-safe PID tracking for the live-capture FFmpeg children.
//!
//! Two atomics — one per FFmpeg role — let the cross-process termination
//! paths (atexit + the vendored tao's `applicationWillTerminate` hook)
//! find and SIGTERM the children without taking any Rust/Tokio locks.
//! Live in their own module so the signal-safety contract (no allocation,
//! no panic, no Tauri state) stays visually obvious.

use std::sync::atomic::AtomicI32;

/// PID of the currently running FFmpeg child, or 0 if none.
///
/// Exported with `#[no_mangle]` so the vendored `tao`'s
/// `applicationWillTerminate` callback can read it directly (see
/// `vendor/tao/src/platform_impl/macos/app_delegate.rs`) and SIGTERM the
/// child BEFORE AppKit reaches `exit()` — SIGTERM, not SIGKILL, for the
/// reason spelled out on `kill_ffmpeg_on_exit` below. The atexit path is
/// also wired below as a secondary safety net — in practice, some macOS
/// termination paths skip atexit entirely (Cocoa's `_exit` fallback under
/// shutdown pressure), so the `applicationWillTerminate` hook is what
/// reliably releases the camera on Cmd+Q.
///
/// Type is `AtomicI32` for lock-free access from signal-safe contexts;
/// repr matches C `int32_t`, so the extern declaration on the tao side
/// stays ABI-compatible.
#[no_mangle]
pub static DBP_FFMPEG_PID: AtomicI32 = AtomicI32::new(0);

/// PID of the currently running preview FFmpeg child (network-stream
/// preview before the user commits to a capture), or 0 if none. Tracked
/// separately from `DBP_FFMPEG_PID` so the preview pipeline can run
/// alongside an in-progress recording without either kill stomping on
/// the other. Same atexit / `applicationWillTerminate` cleanup applies —
/// the tao hook must list this static alongside `DBP_FFMPEG_PID`, or a
/// Cmd+Q with only a preview running leaks the child (window close and
/// `RunEvent::ExitRequested` stop it by other means; Cmd+Q reaches
/// neither).
#[no_mangle]
pub static DBP_PREVIEW_PID: AtomicI32 = AtomicI32::new(0);

/// Signal-safe atexit callback: send `SIGTERM` to the tracked FFmpeg
/// child(ren) if any are alive. Keep this body minimal — it runs in
/// libc's atexit context during process shutdown, where most
/// Rust/Tokio/Tauri machinery is either gone or unsafe to touch.
///
/// **Why SIGTERM, not SIGKILL.** FFmpeg's default signal handler treats
/// SIGTERM (and SIGINT/SIGQUIT/SIGHUP) the same as receiving `q` on
/// stdin: flush the current packet, write the trailing `moov` atom,
/// run the `+faststart` second pass, then exit. SIGKILL bypasses all
/// of that and leaves a moov-less MP4 — which is exactly the symptom
/// we kept hitting on Cmd+Q. The tao patch skips `RunEvent::ExitRequested`
/// on that path, so on macOS the vendored `applicationWillTerminate` hook
/// (see `DBP_FFMPEG_PID`) is what normally SIGTERMs the child, and this
/// atexit is the fallback for the termination paths that reach it.
///
/// We do NOT wait for FFmpeg to actually exit — atexit must stay fast.
/// After SIGTERM is delivered and the parent process exits, FFmpeg is
/// reparented to launchd / init and finishes its own cleanup on its
/// own. The recording file ends up properly finalized on disk.
#[cfg(unix)]
extern "C" fn kill_ffmpeg_on_exit() {
    use std::sync::atomic::Ordering;
    for tracker in [&DBP_FFMPEG_PID, &DBP_PREVIEW_PID] {
        let pid = tracker.swap(0, Ordering::SeqCst);
        if pid > 0 {
            // SAFETY: libc::kill with a non-zero pid is safe; the worst case is
            // ESRCH (child already gone) which we ignore.
            unsafe {
                libc::kill(pid, libc::SIGTERM);
            }
        }
    }
}

/// Register the atexit callback once at app startup. Must be called from
/// `lib.rs` before any live capture can run.
pub fn install_exit_handler() {
    #[cfg(unix)]
    unsafe {
        libc::atexit(kill_ffmpeg_on_exit);
    }
}

// ─── Crash survivors: the on-disk PID record ────────────────────────────────

/// File holding the PIDs of the FFmpeg children that were alive when this
/// process last wrote it, one per line.
///
/// The in-memory atomics above only help a process that still gets to run its
/// shutdown path. After a segfault, an abort or a Windows task kill nothing
/// runs, and the child is re-parented and keeps the camera and keeps writing.
/// Linux arms `PR_SET_PDEATHSIG` and Windows uses a job object, but **macOS
/// has no kernel equivalent** — this record is how the next launch finds the
/// survivors.
/// Resolved once at startup and kept here, so the shutdown paths that need to
/// clear the record — `force_stop`, `stop_capture_session` — do not have to
/// carry an `AppHandle` they otherwise have no use for.
static PID_RECORD_PATH: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

fn pid_record_path() -> Option<&'static std::path::Path> {
    PID_RECORD_PATH.get().map(|path| path.as_path())
}

/// Resolve and remember where the record lives. Call once from `lib.rs` setup,
/// before [`sweep_orphaned_ffmpeg`].
pub fn init_pid_record(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Ok(dir) = app.path().app_data_dir() {
        let _ = PID_RECORD_PATH.set(dir.join("live-ffmpeg.pids"));
    }
}

/// Write the currently tracked PIDs, atomically (temp file + rename) so a
/// crash mid-write cannot leave a half-parsed record.
pub fn record_live_pids() {
    use std::io::Write;
    use std::sync::atomic::Ordering;

    let Some(path) = pid_record_path() else {
        return;
    };
    let pids: Vec<String> = [&DBP_FFMPEG_PID, &DBP_PREVIEW_PID]
        .iter()
        .map(|tracker| tracker.load(Ordering::SeqCst))
        .filter(|pid| *pid > 0)
        .map(|pid| pid.to_string())
        .collect();

    if pids.is_empty() {
        let _ = std::fs::remove_file(path);
        return;
    }
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let temp = path.with_extension("pids.tmp");
    let written = std::fs::File::create(&temp)
        .and_then(|mut file| file.write_all(pids.join("\n").as_bytes()));
    if written.is_ok() {
        let _ = std::fs::rename(&temp, path);
    } else {
        let _ = std::fs::remove_file(&temp);
    }
}

/// Forget the record — the children are gone and their PIDs are now free for
/// the OS to hand to anything else.
pub fn clear_live_pid_record() {
    if let Some(path) = pid_record_path() {
        let _ = std::fs::remove_file(path);
    }
}

/// True when `pid` is alive **and** is an ffmpeg process.
///
/// The second half matters: PIDs are recycled, and a record left by a crash
/// hours ago may well name something unrelated by now. Signalling that would
/// be a very unpleasant bug, so the name is checked before anything is sent.
#[cfg(unix)]
fn is_live_ffmpeg(pid: i32) -> bool {
    let Ok(output) = std::process::Command::new("ps")
        .args(["-p", &pid.to_string(), "-o", "comm="])
        .output()
    else {
        return false;
    };
    if !output.status.success() {
        return false;
    }
    let name = String::from_utf8_lossy(&output.stdout);
    let name = name.trim();
    // `comm` is the executable path on macOS, the bare name on Linux.
    std::path::Path::new(name)
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with("ffmpeg"))
}

/// Ask any FFmpeg that survived a crash of the previous run to finish up.
///
/// SIGTERM, not SIGKILL, for the reason on [`kill_ffmpeg_on_exit`]: it makes
/// FFmpeg write the trailing moov atom, so yesterday's half-recorded match is
/// a playable file rather than a write-off. The record is cleared either way —
/// a stale PID must not be retried at every launch.
///
/// Windows is covered by the job object instead (the kernel kills the members
/// when the host dies, so there is nothing left to find) and Linux by
/// `PR_SET_PDEATHSIG`; this exists mainly for macOS, which has neither.
pub fn sweep_orphaned_ffmpeg() {
    let Some(path) = pid_record_path() else {
        return;
    };
    let Ok(contents) = std::fs::read_to_string(path) else {
        return;
    };
    let _ = std::fs::remove_file(path);

    for line in contents.lines() {
        let Ok(pid) = line.trim().parse::<i32>() else {
            continue;
        };
        if pid <= 0 {
            continue;
        }
        #[cfg(unix)]
        {
            if !is_live_ffmpeg(pid) {
                continue;
            }
            log::warn!("FFmpeg {pid} survived a previous run; asking it to finish and exit");
            // SAFETY: non-zero pid, verified above to still be an ffmpeg
            // process. ESRCH (it exited in between) is ignored.
            unsafe {
                libc::kill(pid, libc::SIGTERM);
            }
        }
        #[cfg(not(unix))]
        {
            log::info!("ignoring recorded FFmpeg pid {pid}: the job object already handles this");
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_recycled_pid_is_not_mistaken_for_ffmpeg() {
        // The sweep runs at launch against PIDs recorded before a crash that
        // may have happened hours ago, by which point the OS has very likely
        // handed those numbers to something else. Signalling blind would make
        // this feature worse than the bug it fixes, so the name is checked.
        // This test process is alive and is definitely not ffmpeg.
        let me = std::process::id() as i32;
        assert!(
            !is_live_ffmpeg(me),
            "a live non-ffmpeg process must never be signalled"
        );
    }

    #[test]
    fn a_dead_pid_is_not_signalled() {
        // A PID that is not running at all must also be refused, rather than
        // producing an error that the caller might ignore.
        assert!(!is_live_ffmpeg(i32::MAX));
    }

    #[test]
    fn the_record_is_a_no_op_until_a_path_is_known() {
        // `init_pid_record` runs in setup; nothing should panic or write
        // anywhere if a code path reaches these before that (or in tests).
        record_live_pids();
        clear_live_pid_record();
        sweep_orphaned_ffmpeg();
    }
}
