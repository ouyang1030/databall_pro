//! Free-space checks for the paths the app writes large files to.
//!
//! One implementation, shared by the live-capture guard and the burn-in
//! export guard. There were two, byte-identical on Unix down to the SAFETY
//! comment, and the copy in `burn_in.rs` said so: *"Keep parity with the
//! existing live-recording guard"*. Parity by discipline is what this
//! removes — including the Windows stub both carried, which returned
//! `u64::MAX` and therefore let every write through unchecked.

use std::path::Path;

/// Free bytes on the volume containing `path`.
///
/// Returns `u64::MAX` when the volume cannot be interrogated, so a failed
/// check permits the operation rather than blocking it: these guards exist to
/// give the user a clear "not enough space" message before a long export, not
/// to be the last line of defence. The filesystem still fails the write if it
/// is genuinely full.
pub fn available_bytes(path: &Path) -> u64 {
    available_bytes_impl(path)
}

#[cfg(unix)]
fn available_bytes_impl(path: &Path) -> u64 {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let Ok(path) = CString::new(path.as_os_str().as_bytes()) else {
        return u64::MAX;
    };
    // SAFETY: statvfs accepts a valid NUL-terminated path and initializes the
    // supplied struct when it returns zero.
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statvfs(path.as_ptr(), &mut stat) } != 0 {
        return u64::MAX;
    }
    stat.f_bavail as u64 * stat.f_frsize as u64
}

#[cfg(windows)]
fn available_bytes_impl(path: &Path) -> u64 {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    // Both copies of this used to return `u64::MAX` here with a comment
    // saying the system API was not wired up yet — so on Windows neither
    // guard ever fired. The `windows` crate and this exact feature
    // (`Win32_Storage_FileSystem`) were already dependencies, used a few
    // modules over for `MoveFileExW`.
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut free_to_caller: u64 = 0;
    // SAFETY: `wide` is a NUL-terminated UTF-16 path that outlives the call,
    // and the out-pointer refers to a live local.
    let result = unsafe {
        GetDiskFreeSpaceExW(PCWSTR(wide.as_ptr()), Some(&mut free_to_caller), None, None)
    };
    match result {
        Ok(()) => free_to_caller,
        Err(error) => {
            log::debug!("Could not read free space for {}: {error}", path.display());
            u64::MAX
        }
    }
}

#[cfg(not(any(unix, windows)))]
fn available_bytes_impl(_path: &Path) -> u64 {
    u64::MAX
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_free_space_for_a_real_directory() {
        let dir = tempfile::tempdir().expect("tempdir");
        let free = available_bytes(dir.path());

        assert!(free > 0, "a writable temp dir should report free space");
        assert_ne!(
            free,
            u64::MAX,
            "u64::MAX is the give-up value; a real directory must be measurable, \
             which is what the Windows stub this replaced never was"
        );
    }

    #[test]
    fn an_unreadable_path_permits_the_operation() {
        // The guards warn the user before a long write; they are not the last
        // line of defence, so a path we cannot interrogate must not block.
        assert_eq!(
            available_bytes(Path::new("/definitely/not/a/real/volume/xyzzy")),
            u64::MAX
        );
    }
}
