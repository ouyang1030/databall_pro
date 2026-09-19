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
