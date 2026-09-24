//! Child-process helpers shared by every command that shells out.

use std::process::Command;

/// Keep a console child process from opening a console window on Windows.
///
/// Release builds are `windows_subsystem = "windows"`, so a console program
/// such as FFmpeg or yt-dlp gets a window of its own unless told otherwise.
/// For a live capture that is worse than untidy: closing the stray window
/// sends FFmpeg `CTRL_CLOSE_EVENT`, which kills it before it writes the MP4's
/// moov atom. A no-op on other platforms.
pub fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// Tie a child's lifetime to this process, so it cannot outlive a host that
/// dies without running its shutdown path.
///
/// The orderly exits are already covered: the atexit hook, the vendored tao
/// `applicationWillTerminate` hook and `RunEvent::ExitRequested` all SIGTERM
/// the tracked children so FFmpeg writes its moov atom. **None of them run
/// after a segfault, an abort, or a Windows task kill.** There the child is
/// re-parented to launchd / init and keeps the camera and keeps writing until
/// the disk fills, and the next launch does not look for it.
///
/// What this gives you per platform:
///
/// - **Linux**: `PR_SET_PDEATHSIG` with `SIGTERM` — the kernel signals the
///   child when its parent dies, with the same signal the orderly path uses,
///   so the MP4 is still finalized.
/// - **Windows**: handled once at the process level by a kill-on-close Job
///   Object (see [`assign_to_host_job`]); here this only hides the console.
/// - **macOS**: no kernel equivalent exists. Covered by the startup sweep
///   instead — PIDs are recorded while they run and signalled at next launch.
///
/// Call this on **every** FFmpeg spawn, not just live capture: a background
/// proxy encode that survives a crash burns a core until it finishes writing
/// a file nothing will ever publish.
pub fn tie_to_host(command: &mut Command) {
    hide_console(command);

    #[cfg(target_os = "linux")]
    {
        use std::io;
        use std::os::unix::process::CommandExt;
        // SAFETY: `pre_exec` runs between fork and exec, where only
        // async-signal-safe calls are allowed. `prctl` and `getppid` are both
        // on that list, and this closure allocates nothing, takes no lock and
        // cannot panic.
        unsafe {
            command.pre_exec(|| {
                // 1 == PR_SET_PDEATHSIG
                if libc::prctl(1, libc::SIGTERM) != 0 {
                    return Err(io::Error::last_os_error());
                }
                // The parent may have died between fork and here, in which
                // case the death signal just armed will never fire.
                if libc::getppid() == 1 {
                    std::process::exit(0);
                }
                Ok(())
            });
        }
    }
}

/// [`tie_to_host`] for Tokio's `Command`, which wraps the std one.
pub fn tie_to_host_tokio(command: &mut tokio::process::Command) {
    tie_to_host(command.as_std_mut());
}

/// Put this process — and therefore every child it spawns afterwards — into a
/// Job Object that kills its members when the last handle to it closes, which
/// the kernel does for us when the process dies, however it dies.
///
/// Windows has no `PR_SET_PDEATHSIG`; this is the equivalent. It applies to
/// children spawned *after* the assignment, so it is called once during setup
/// rather than per spawn. Failure is logged and the app continues: this is a
/// safety net for crashes, not a feature anything depends on.
#[cfg(windows)]
pub fn assign_to_host_job() {
    use std::mem;
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::GetCurrentProcess;

    // SAFETY: plain Win32 calls with locally owned, correctly sized structs.
    // The job handle is deliberately leaked: it must stay open for the life of
    // the process, because closing it is what kills the members.
    unsafe {
        let job = match CreateJobObjectW(None, None) {
            Ok(handle) => handle,
            Err(error) => {
                log::warn!(
                    "could not create the job object ({error}); FFmpeg may outlive a host crash"
                );
                return;
            }
        };
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if let Err(error) = SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) {
            log::warn!(
                "could not set job object limits ({error}); FFmpeg may outlive a host crash"
            );
            let _ = CloseHandle(job);
            return;
        }
        if let Err(error) = AssignProcessToJobObject(job, GetCurrentProcess()) {
            log::warn!(
                "could not assign this process to a job object ({error}); FFmpeg may outlive a host crash"
            );
            let _ = CloseHandle(job);
            return;
        }
        log::info!("assigned to a kill-on-close job object");
    }
}

#[cfg(not(windows))]
pub fn assign_to_host_job() {}
