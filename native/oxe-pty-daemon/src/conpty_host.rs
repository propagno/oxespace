// ConPTY on the Windows 10 kernel generation (including Server 2022)
// stalls under sustained parallel writes. Newer systems keep their OS host.
fn use_bundled_host(build: Option<&str>) -> bool {
    matches!(
        build.and_then(|s| s.parse::<u32>().ok()),
        Some(17763..=21999)
    )
}

#[cfg(all(windows, target_arch = "x86_64"))]
pub(super) fn prepare() {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::LibraryLoader::{
        LoadLibraryExW, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR, LOAD_LIBRARY_SEARCH_SYSTEM32,
    };

    if !use_bundled_host(sysinfo::System::kernel_version().as_deref()) {
        return;
    }
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let Some(bin) = exe.parent() else { return };
    let host = bin.join("conpty");
    if !host.join("OpenConsole.exe").is_file() {
        return;
    }
    let dll: Vec<u16> = host
        .join("conpty.dll")
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    // SAFETY: absolute, NUL-terminated path in the packaged native directory.
    // Keep this reference for the daemon lifetime. portable-pty looks up the
    // loaded module by basename. Do not change the search path of child shells.
    let module = unsafe {
        LoadLibraryExW(
            dll.as_ptr(),
            std::ptr::null_mut(),
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32,
        )
    };
    if module.is_null() {
        eprintln!("[pty] bundled console unavailable, using system console");
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_legacy_conpty_builds_use_the_compatibility_host() {
        for build in ["17763", "19045", "20348"] {
            assert!(super::use_bundled_host(Some(build)));
        }
        for build in [
            None,
            Some("unknown"),
            Some("10240"),
            Some("22000"),
            Some("26300"),
        ] {
            assert!(!super::use_bundled_host(build));
        }
    }
}
