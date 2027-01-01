//! Aggregated CPU & memory accounting across process trees (PTY sessions, agent CLIs, MCP servers).

pub(crate) mod agent_roles;
#[cfg(target_os = "linux")]
mod linux_memory;
#[cfg(windows)]
pub mod private_memory;
#[cfg(any(target_os = "linux", test))]
mod rollup;

use crate::job::ProcessTreeGuard;
use crate::protocol::{
    OsProcessSampleResult, ProcessGroupUsage, ResourceSample, ResourceUsageResult,
};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

#[derive(Clone)]
pub struct TrackedGroup {
    pub group_id: String,
    pub kind: String,
    pub label: String,
    pub guard: Arc<ProcessTreeGuard>,
}

pub struct ResourceCollector {
    sys: System,
    #[cfg(target_os = "linux")]
    proportional: Option<linux_memory::Collector>,
}

impl ResourceCollector {
    pub fn new() -> Self {
        Self {
            sys: System::new(),
            #[cfg(target_os = "linux")]
            proportional: (std::env::var_os("OXESPACE_LINUX_PSS").as_deref()
                == Some(std::ffi::OsStr::new("1")))
            .then(linux_memory::Collector::default),
        }
    }

    #[cfg(target_os = "linux")]
    pub fn enrich_linux(&mut self, samples: &mut [ResourceSample]) {
        if let Some(meter) = &mut self.proportional {
            meter.enrich(samples);
        }
    }

    pub fn available_ram(&mut self) -> (u64, u64) {
        self.sys
            .refresh_memory_specifics(sysinfo::MemoryRefreshKind::nothing().with_ram());
        (self.sys.available_memory(), self.sys.total_memory())
    }

    /// Samples all OS processes natively (replaces `powershell.exe Get-CimInstance` on Windows and `/bin/ps` on Linux).
    pub fn sample_os_processes(&mut self) -> Vec<OsProcessSampleResult> {
        self.sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_memory().with_cpu(),
        );
        let logical_cpus = std::thread::available_parallelism()
            .map(|n| n.get() as f32)
            .unwrap_or(1.0)
            .max(1.0);
        let mut out = Vec::with_capacity(self.sys.processes().len());
        for (pid, proc_info) in self.sys.processes() {
            let pid_num = pid.as_u32();
            if pid_num == 0 || proc_info.thread_kind().is_some() {
                continue;
            }
            let ppid = proc_info.parent().map(|p| p.as_u32()).unwrap_or(0);
            let normalized_cpu = ((proc_info.cpu_usage() / logical_cpus) * 10.0).round() / 10.0;
            out.push(OsProcessSampleResult {
                pid: pid_num,
                ppid,
                name: proc_info.name().to_string_lossy().into_owned(),
                cpu_percent: if normalized_cpu.is_finite() && normalized_cpu > 0.0 {
                    normalized_cpu
                } else {
                    0.0
                },
                memory_bytes: proc_info.memory(),
            });
        }
        out
    }

    #[cfg(all(test, any(windows, target_os = "linux")))]
    pub fn collect(
        &mut self,
        groups: &HashMap<String, TrackedGroup>,
        root_pids: Option<&[u32]>,
    ) -> ResourceUsageResult {
        self.collect_tracked(groups, root_pids, &mut Vec::new())
    }

    pub fn collect_tracked<'a>(
        &mut self,
        groups: &'a HashMap<String, TrackedGroup>,
        root_pids: Option<&[u32]>,
        retired: &mut Vec<&'a TrackedGroup>,
    ) -> ResourceUsageResult {
        self.sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing()
                .with_memory()
                .with_cpu()
                .with_disk_usage(),
        );
        let cpus = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1) as f32;
        let cpu = |p: &sysinfo::Process| (p.cpu_usage() / cpus).max(0.0);
        // One fresh inventory for every group and the wire scope. The OS table
        // already indexes process identities, including starts for reused PIDs.
        let processes = self
            .sys
            .processes()
            .iter()
            // Linux sysinfo also lists each task with the process's entire RSS.
            .filter(|(pid, p)| pid.as_u32() > 0 && p.thread_kind().is_none());
        let mut tree = crate::chat_resources::ProcessTree::default();
        if !groups.is_empty() || root_pids.is_some() {
            for (pid, p) in processes.clone() {
                let Some(parent) = p.parent().filter(|id| id.as_u32() > 0) else {
                    continue;
                };
                let parent_start = self
                    .sys
                    .process(parent)
                    .filter(|p| p.thread_kind().is_none())
                    .map(|p| p.start_time());
                tree.link(pid.as_u32(), parent.as_u32(), p.start_time(), parent_start);
            }
        }

        let daemon_pid = std::process::id();
        let daemon_memory_bytes = self
            .sys
            .process(Pid::from_u32(daemon_pid))
            .map(|p| p.memory())
            .unwrap_or(0);

        let mut group_results = Vec::with_capacity(groups.len());
        let mut total_memory_bytes = daemon_memory_bytes;
        let mut total_cpu_percent = self
            .sys
            .process(Pid::from_u32(daemon_pid))
            .map(cpu)
            .unwrap_or(0.0);
        let mut counted = HashSet::from([daemon_pid]);
        let mut total_processes: usize = 1; // includes daemon itself

        for group in groups.values() {
            // Windows jobs can still own detached children. Unix has no
            // independent membership list: re-scanning /proc for every group
            // would also mix identities from different moments in time.
            #[cfg(windows)]
            let seeds = group.guard.job_pids();
            #[cfg(not(windows))]
            let seeds = vec![group.guard.root_pid()];
            // An empty OS snapshot alone is never evidence of job exit.
            // PTYs and MCPs have their own explicit lifecycle.
            if seeds.is_empty() && group.kind == "agent" {
                retired.push(group);
                continue;
            }
            let visited = tree.descendants(seeds);

            let mut live_pids = Vec::new();
            let mut mem_bytes: u64 = 0;
            let mut cpu_pct: f32 = 0.0;
            for pid in visited {
                if let Some(proc_info) = self.sys.process(Pid::from_u32(pid)) {
                    if proc_info.thread_kind().is_some() {
                        continue;
                    }
                    live_pids.push(pid);
                    mem_bytes = mem_bytes.saturating_add(proc_info.memory());
                    let usage = cpu(proc_info);
                    cpu_pct += usage;
                    if counted.insert(pid) {
                        total_cpu_percent += usage;
                        total_memory_bytes = total_memory_bytes.saturating_add(proc_info.memory());
                        total_processes += 1;
                    }
                }
            }
            live_pids.sort_unstable();
            if live_pids.is_empty() {
                continue;
            }

            group_results.push(ProcessGroupUsage {
                group_id: group.group_id.clone(),
                kind: group.kind.clone(),
                label: group.label.clone(),
                root_pid: group.guard.root_pid(),
                process_count: live_pids.len(),
                pids: live_pids,
                memory_bytes: mem_bytes,
                cpu_percent: (cpu_pct * 10.0).round() / 10.0,
            });
        }

        group_results.sort_by(|a, b| b.memory_bytes.cmp(&a.memory_bytes));

        // Keep aggregate counters independent of the caller's additional roots.
        // Preserve source order for ties, but materialize only requested samples.
        let owned = root_pids.map(|roots| tree.owned(daemon_pid, roots, &group_results));
        let agents = agent_roles::members(root_pids, &group_results);
        let samples: Vec<ResourceSample> = processes
            .filter(|(pid, _)| owned.as_ref().is_none_or(|ids| ids.contains(&pid.as_u32())))
            .map(|(pid, p)| {
                let io = p.disk_usage();
                let name = p.name().to_string_lossy();
                ResourceSample {
                    agent_role: agents
                        .as_ref()
                        .filter(|ids| ids.contains(&pid.as_u32()))
                        .map(|_| agent_roles::executable(&name)),
                    pid: pid.as_u32(),
                    ppid: p.parent().map(|id| id.as_u32()).unwrap_or(0),
                    started: p.start_time(),
                    private_resident_bytes: None,
                    private_commit_bytes: None,
                    pss_requested: None,
                    pss_bytes: None,
                    swap_pss_bytes: None,
                    pss_sampled_at: None,
                    cpu_percent: cpu(p),
                    memory_bytes: p.memory(),
                    read_bytes: io.total_read_bytes,
                    written_bytes: io.total_written_bytes,
                    app_instance: name.eq_ignore_ascii_case("oxespace.exe")
                        || name.eq_ignore_ascii_case("oxespace"),
                }
            })
            .collect();

        ResourceUsageResult {
            daemon_pid,
            daemon_memory_bytes,
            total_memory_bytes,
            total_cpu_percent: (total_cpu_percent * 10.0).round() / 10.0,
            total_processes,
            groups: group_results,
            samples,
            timings: None,
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn metrics_exclude_secondary_threads() {
    let pid = std::process::id();
    let tid: u32 = std::fs::read_link("/proc/thread-self")
        .unwrap()
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert_ne!(pid, tid);
    let mut collector = ResourceCollector::new();
    let usage = collector.collect(&HashMap::new(), None);
    assert!(usage.samples.iter().any(|s| s.pid == pid));
    assert!(!usage.samples.iter().any(|s| s.pid == tid));
    let processes = collector.sample_os_processes();
    assert!(processes.iter().any(|p| p.pid == pid));
    assert!(!processes.iter().any(|p| p.pid == tid));
}
