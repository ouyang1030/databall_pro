//! Child-process helpers shared by every command that shells out.

use std::io;
use std::process::{Child, Command};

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
///   child when the *thread* that started it ends, with the same signal the
///   orderly path uses, so the MP4 is still finalized.
/// - **Windows**: only hides the console here. [`spawn_tied`] does the rest.
/// - **macOS**: no kernel equivalent exists. Covered by the startup sweep
///   instead — PIDs are recorded while they run and signalled at next launch.
///
/// Call this on every FFmpeg that the calling thread waits for: a background
/// encode that survives a crash burns a core until it finishes writing a file
/// nothing will ever publish. An FFmpeg that runs on after the call, as a live
/// capture does, needs [`spawn_tied`] instead.
pub fn tie_to_host(command: &mut Command) {
    hide_console(command);

    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: `pre_exec` runs between fork and exec, where only
        // async-signal-safe calls are allowed. `prctl`, `getppid` and `_exit`
        // are all on that list, and this closure allocates nothing, takes no
        // lock and cannot panic. `_exit`, not `exit`: the latter would run the
        // host's atexit hooks (including `kill_ffmpeg_on_exit`) in the child.
        unsafe {
            command.pre_exec(|| {
                // 1 == PR_SET_PDEATHSIG
                if libc::prctl(1, libc::SIGTERM) != 0 {
                    return Err(io::Error::last_os_error());
                }
                // The parent may have died between fork and here, in which
                // case the death signal just armed will never fire.
                if libc::getppid() == 1 {
                    libc::_exit(0);
                }
                Ok(())
            });
        }
    }
}

/// A [`Command`] already passed through [`tie_to_host`], for the call sites
/// that build and run one in a single chain.
pub fn tied_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(program);
    tie_to_host(&mut command);
    command
}

/// [`tie_to_host`] for Tokio's `Command`, which wraps the std one.
pub fn tie_to_host_tokio(command: &mut tokio::process::Command) {
    tie_to_host(command.as_std_mut());
}

/// Start a child that runs on after this call, tied to this process.
///
/// Commands run on Tokio's blocking threads, which end after ten idle seconds.
/// On Linux a tied child ends with the thread that started it, so there one
/// thread that never ends starts them all.
pub fn spawn_tied(mut command: Command) -> io::Result<Child> {
    tie_to_host(&mut command);
    #[cfg(target_os = "linux")]
    let child = spawn_on_lasting_thread(command)?;
    #[cfg(not(target_os = "linux"))]
    let child = command.spawn()?;
    tie_child_to_host(&child);
    Ok(child)
}

#[cfg(target_os = "linux")]
fn spawn_on_lasting_thread(command: Command) -> io::Result<Child> {
    use std::sync::{mpsc, OnceLock};
    type Request = (Command, mpsc::Sender<io::Result<Child>>);

    static STARTER: OnceLock<mpsc::Sender<Request>> = OnceLock::new();
    let starter = STARTER.get_or_init(|| {
        let (requests, inbox) = mpsc::channel::<Request>();
        std::thread::spawn(move || {
            for (mut command, reply) in inbox {
                let _ = reply.send(command.spawn());
            }
        });
        requests
    });

    let (reply, started) = mpsc::channel();
    starter.send((command, reply)).map_err(io::Error::other)?;
    started.recv().map_err(io::Error::other)?
}

/// Windows half of [`spawn_tied`]: put a spawned child into a kill-on-close
/// Job Object whose only handle this process holds, so the kernel kills the
/// child when this process dies, however it dies. No-op elsewhere.
///
/// Only the children passed here join the job. The host itself must not: a
/// job is inherited by every process it spawns, and the updater's installer
/// and anything the opener launches would then be killed when the app exits.
pub(crate) fn tie_child_to_host(child: &Child) {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        assign_to_host_job(child.as_raw_handle());
    }
    #[cfg(not(windows))]
    let _ = child;
}

/// [`tie_child_to_host`] for Tokio's `Child`.
pub fn tie_tokio_child_to_host(child: &tokio::process::Child) {
    #[cfg(windows)]
    {
        if let Some(handle) = child.raw_handle() {
            assign_to_host_job(handle);
        }
    }
    #[cfg(not(windows))]
    let _ = child;
}

/// The process-wide kill-on-close job, created on first use. `None` when
/// creation failed; that is logged once and children then run untied.
#[cfg(windows)]
fn host_job() -> Option<windows::Win32::Foundation::HANDLE> {
    use std::sync::OnceLock;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::{
        CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    // Stored as an address: `HANDLE` is not `Send`. The handle is deliberately
    // never closed — closing it is what kills the members.
    static JOB: OnceLock<Option<usize>> = OnceLock::new();
    let job = JOB.get_or_init(|| {
        // SAFETY: plain Win32 calls with a locally owned, correctly sized struct.
        unsafe {
            let job = match CreateJobObjectW(None, None) {
                Ok(job) => job,
                Err(error) => {
                    log::warn!("could not create the job object ({error}); FFmpeg may outlive a host crash");
                    return None;
                }
            };
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            if let Err(error) = SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            ) {
                log::warn!(
                    "could not set job object limits ({error}); FFmpeg may outlive a host crash"
                );
                return None;
            }
            Some(job.0 as usize)
        }
    });
    job.map(|address| HANDLE(address as *mut std::ffi::c_void))
}

#[cfg(windows)]
fn assign_to_host_job(child: std::os::windows::io::RawHandle) {
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::AssignProcessToJobObject;

    let Some(job) = host_job() else {
        return;
    };
    // SAFETY: `child` is the live process handle owned by the caller's `Child`.
    if let Err(error) = unsafe { AssignProcessToJobObject(job, HANDLE(child)) } {
        log::warn!("could not tie FFmpeg to the host job ({error}); it may outlive a host crash");
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::Duration;

    // On Linux, a capture was ended ten seconds after it had started, together
    // with the idle thread it was started on.
    #[test]
    fn a_tied_child_outlives_the_thread_that_asked_for_it() {
        let mut child = std::thread::spawn(|| {
            let mut command = Command::new("sleep");
            command.arg("30");
            spawn_tied(command).unwrap()
        })
        .join()
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));

        let ended = child.try_wait().unwrap();
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(ended, None);
    }

    #[test]
    fn a_program_that_cannot_start_is_an_error() {
        assert!(spawn_tied(Command::new("no-such-program")).is_err());
    }
}
