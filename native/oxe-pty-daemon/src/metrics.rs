//! Aggregated CPU & memory accounting across process trees (PTY sessions, agent CLIs, MCP servers).

use crate::job::ProcessTreeGuard;
use crate::protocol::{OsProcessSampleResult, ProcessGroupUsage, ResourceUsageResult};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

pub struct TrackedGroup {
    pub group_id: String,
    pub kind: String,
    pub label: String,
    pub guard: Arc<ProcessTreeGuard>,
}

pub struct ResourceCollector {
    sys: System,
}

impl ResourceCollector {
    pub fn new() -> Self {
        Self { sys: System::new() }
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
            if pid_num == 0 {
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

    pub fn collect(&mut self, groups: &HashMap<String, TrackedGroup>) -> ResourceUsageResult {
        self.sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_memory().with_cpu(),
        );

        // Build parent -> children map to also include descendants outside Job Objects (Linux / fallback).
        let mut children_map: HashMap<u32, Vec<u32>> = HashMap::new();
        for (pid, proc_info) in self.sys.processes() {
            if let Some(ppid) = proc_info.parent() {
                children_map
                    .entry(ppid.as_u32())
                    .or_default()
                    .push(pid.as_u32());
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
        let mut total_cpu_percent: f32 = 0.0;
        let mut total_processes: usize = 1; // includes daemon itself

        for group in groups.values() {
            let mut visited: HashSet<u32> = HashSet::new();
            let mut queue: Vec<u32> = group.guard.job_pids();
            if !queue.contains(&group.guard.root_pid()) {
                queue.push(group.guard.root_pid());
            }

            while let Some(pid) = queue.pop() {
                if !visited.insert(pid) {
                    continue;
                }
                if let Some(kids) = children_map.get(&pid) {
                    for &kid in kids {
                        if !visited.contains(&kid) {
                            queue.push(kid);
                        }
                    }
                }
            }

            let mut live_pids = Vec::new();
            let mut mem_bytes: u64 = 0;
            let mut cpu_pct: f32 = 0.0;
            for pid in visited {
                if let Some(proc_info) = self.sys.process(Pid::from_u32(pid)) {
                    live_pids.push(pid);
                    mem_bytes = mem_bytes.saturating_add(proc_info.memory());
                    cpu_pct += proc_info.cpu_usage();
                }
            }
            live_pids.sort_unstable();
            if live_pids.is_empty() {
                continue;
            }

            total_memory_bytes = total_memory_bytes.saturating_add(mem_bytes);
            total_cpu_percent += cpu_pct;
            total_processes += live_pids.len();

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

        ResourceUsageResult {
            daemon_pid,
            daemon_memory_bytes,
            total_memory_bytes,
            total_cpu_percent: (total_cpu_percent * 10.0).round() / 10.0,
            total_processes,
            groups: group_results,
        }
    }
}
