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
