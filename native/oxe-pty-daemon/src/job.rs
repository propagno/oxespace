//! Cross-platform process-tree supervisor.
//! - Windows: Win32 Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) — guarantees
//!   instant kernel-level termination of the entire process tree (including detached
//!   grandchildren like `agy.exe.179670...`) and accurate PID enumeration.
//! - Unix/Linux: tracks root PID / process group and signals group + descendants.

#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::mem::size_of;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicProcessIdList,
        JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
        TerminateJobObject, JOBOBJECT_BASIC_PROCESS_ID_LIST, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Threading::{
        OpenProcess, TerminateProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_QUOTA,
        PROCESS_TERMINATE,
    };

    pub struct ProcessTreeGuard {
        job: HANDLE,
        root_pid: u32,
    }

    // SAFETY: Win32 HANDLEs for Job Objects are thread-safe kernel handles.
    unsafe impl Send for ProcessTreeGuard {}
    unsafe impl Sync for ProcessTreeGuard {}

    impl ProcessTreeGuard {
        pub fn attach(pid: u32) -> Result<Self, String> {
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return Err("CreateJobObjectW failed".into());
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const c_void,
                    size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 {
                    CloseHandle(job);
                    return Err("SetInformationJobObject failed".into());
                }
                let proc_handle = OpenProcess(
                    PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
                    0,
                    pid,
                );
                if proc_handle.is_null() {
                    CloseHandle(job);
                    return Err(format!("OpenProcess({pid}) failed"));
                }
                let assigned = AssignProcessToJobObject(job, proc_handle);
                CloseHandle(proc_handle);
                if assigned == 0 {
                    // Best-effort: process may already be in a non-nested job on older Windows,
                    // still retain root_pid so terminate() falls back to OpenProcess + TerminateProcess.
                    CloseHandle(job);
                    return Ok(Self {
                        job: std::ptr::null_mut(),
                        root_pid: pid,
                    });
                }
                Ok(Self { job, root_pid: pid })
            }
        }

        pub fn root_pid(&self) -> u32 {
            self.root_pid
        }

        /// Only a successful query proving zero assigned processes returns empty.
        /// On unavailable membership, keep the root as a conservative fallback.
        pub fn job_pids(&self) -> Vec<u32> {
            if self.job.is_null() {
                return vec![self.root_pid];
            }
            // SAFETY: the owned job remains open for this borrow. The buffer is
            // pointer-aligned and holds two DWORD counts followed by ULONG_PTRs.
            // Reject incomplete lists before reading any variable-length entries.
            unsafe {
                let mut buf = [0usize; 512];
                let mut ret_len: u32 = 0;
                let ok = QueryInformationJobObject(
                    self.job,
                    JobObjectBasicProcessIdList,
                    buf.as_mut_ptr() as *mut c_void,
                    size_of::<[usize; 512]>() as u32,
                    &mut ret_len,
                );
                if ok == 0 {
                    return vec![self.root_pid];
                }
                let list = &*(buf.as_ptr() as *const JOBOBJECT_BASIC_PROCESS_ID_LIST);
                let count = list.NumberOfProcessIdsInList as usize;
                let header = 8 / size_of::<usize>();
                if ret_len < 8
                    || count != list.NumberOfAssignedProcesses as usize
                    || count > buf.len() - header
                    || (ret_len as usize) < (header + count) * size_of::<usize>()
                {
                    return vec![self.root_pid];
                }
                let mut pids = Vec::with_capacity(count);
                for &pid in &buf[header..header + count] {
                    if pid == 0 || pid > u32::MAX as usize {
                        return vec![self.root_pid];
                    }
                    pids.push(pid as u32);
                }
                pids
            }
        }

        pub fn terminate(&self) {
            unsafe {
                if !self.job.is_null() {
                    TerminateJobObject(self.job, 1);
                    return;
                }
                let proc_handle = OpenProcess(PROCESS_TERMINATE, 0, self.root_pid);
                if !proc_handle.is_null() {
                    TerminateProcess(proc_handle, 1);
                    CloseHandle(proc_handle);
                }
            }
        }
    }

    impl Drop for ProcessTreeGuard {
        fn drop(&mut self) {
            unsafe {
                if !self.job.is_null() {
                    CloseHandle(self.job);
                    self.job = std::ptr::null_mut();
                }
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use std::collections::{HashMap, HashSet};
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System};

    pub struct ProcessTreeGuard {
        root_pid: u32,
    }

    fn collect_descendants(root_pid: u32) -> Vec<u32> {
        let mut sys = System::new();
        sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing(),
        );
        let mut children_map: HashMap<u32, Vec<u32>> = HashMap::new();
        for (pid, proc_info) in sys.processes() {
            if let Some(ppid) = proc_info.parent() {
                children_map
                    .entry(ppid.as_u32())
                    .or_default()
                    .push(pid.as_u32());
            }
        }
        let self_pid = std::process::id();
        let mut visited = HashSet::new();
        let mut queue = vec![root_pid];
        let mut ordered = Vec::new();
        while let Some(pid) = queue.pop() {
            if pid < 2 || pid == self_pid || !visited.insert(pid) {
                continue;
            }
            ordered.push(pid);
            if let Some(kids) = children_map.get(&pid) {
                for &kid in kids {
                    if !visited.contains(&kid) {
                        queue.push(kid);
                    }
                }
            }
        }
        // Children before root so grandchildren are signalled even if parent exits first.
        ordered.reverse();
        ordered
    }

    impl ProcessTreeGuard {
        pub fn attach(pid: u32) -> Result<Self, String> {
            if pid < 2 {
                return Err(format!("Refusing to track unsafe pid {pid}"));
            }
            Ok(Self { root_pid: pid })
        }

        pub fn root_pid(&self) -> u32 {
            self.root_pid
        }

        pub fn terminate(&self) {
            if self.root_pid < 2 {
                return;
            }
            let pids = collect_descendants(self.root_pid);
            let root = self.root_pid as libc::pid_t;
            unsafe {
                let pgid = libc::getpgid(root);
                if pgid == root && pgid >= 2 && pgid != libc::getpgrp() {
                    let _ = libc::kill(-pgid, libc::SIGTERM);
                }
                for &pid in &pids {
                    let _ = libc::kill(pid as libc::pid_t, libc::SIGTERM);
                }
            }
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(150));
                unsafe {
                    let pgid = libc::getpgid(root);
                    if pgid == root && pgid >= 2 && pgid != libc::getpgrp() {
                        let _ = libc::kill(-pgid, libc::SIGKILL);
                    }
                    for pid in pids {
                        let _ = libc::kill(pid as libc::pid_t, libc::SIGKILL);
                    }
                }
            });
        }
    }
}

pub use imp::ProcessTreeGuard;
