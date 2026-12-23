//! Only query the filtered monitor tree. Older Windows versions may ignore the EX2 tail.
use crate::protocol::ResourceSample;
use std::mem::{size_of, zeroed};
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::Foundation::FILETIME;
use windows_sys::Win32::System::ProcessStatus::{
    GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS_EX2,
};
use windows_sys::Win32::System::Threading::{
    GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};

pub fn enrich(samples: &mut [ResourceSample]) {
    for sample in samples {
        if let Some(counters) = counters(sample.pid, sample.started) {
            sample.private_commit_bytes = Some(counters.PrivateUsage as u64);
            if counters.PrivateWorkingSetSize <= counters.WorkingSetSize {
                sample.private_resident_bytes = Some(counters.PrivateWorkingSetSize as u64);
            }
        }
    }
}

fn counters(pid: u32, started: u64) -> Option<PROCESS_MEMORY_COUNTERS_EX2> {
    // SAFETY: OpenProcess returns null or a new owned handle. All out parameters
    // are distinct initialized integer arrays/structs valid for the calls.
    unsafe {
        let raw = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if raw.is_null() {
            return None;
        }
        let process = OwnedHandle::from_raw_handle(raw);
        let handle = process.as_raw_handle();
        let [mut created, mut exit, mut kernel, mut user]: [FILETIME; 4] = zeroed();
        if GetProcessTimes(handle, &mut created, &mut exit, &mut kernel, &mut user) == 0 {
            return None;
        }
        let ticks = (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime);
        if (ticks / 10_000_000).checked_sub(11_644_473_600)? != started {
            return None;
        }
        let mut info: PROCESS_MEMORY_COUNTERS_EX2 = zeroed();
        let size = size_of::<PROCESS_MEMORY_COUNTERS_EX2>() as u32;
        info.cb = size;
        info.PrivateWorkingSetSize = usize::MAX;
        info.PrivateUsage = usize::MAX;
        if GetProcessMemoryInfo(
            handle,
            (&mut info as *mut PROCESS_MEMORY_COUNTERS_EX2).cast(),
            size,
        ) == 0
            || info.PrivateUsage == usize::MAX
        {
            return None;
        }
        Some(info)
    }
}

#[test]
fn resource_memory_checks_identity_before_enrichment() {
    let pid = std::process::id();
    let mut report = super::ResourceCollector::new().collect(&Default::default(), None);
    let sample = report.samples.iter_mut().find(|s| s.pid == pid).unwrap();
    assert!(counters(pid, sample.started + 1).is_none());
    enrich(std::slice::from_mut(sample));
    assert!(sample.private_commit_bytes.unwrap() > 0);
    if let Some(resident) = sample.private_resident_bytes {
        assert!(resident > 0);
    }
}
