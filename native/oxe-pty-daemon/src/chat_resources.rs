//! Reduce the inventory before serializing getResourceUsage for the Electron monitor.
//! The monitor still assigns the nearest owner, enriches labels and computes interval I/O.
use crate::protocol::{ResourceSample, ResourceUsageResult};
use std::collections::{HashMap, HashSet};

// Apply the same identity check before expanding tracked groups and scoping the wire
// inventory. Otherwise a stale child becomes a trusted job member in the second pass.
pub(crate) fn children_by_parent(samples: &[ResourceSample]) -> HashMap<u32, Vec<u32>> {
    // Match accountResources: an older child cannot belong to a reused parent PID.
    let starts: HashMap<_, _> = samples.iter().map(|s| (s.pid, s.started)).collect();
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for s in samples {
        if matches!(starts.get(&s.ppid), Some(&start) if start <= s.started) {
            children.entry(s.ppid).or_default().push(s.pid);
        }
    }
    children
}

pub fn retain_owned(usage: &mut ResourceUsageResult, root_pids: &[u32]) {
    let mut children = children_by_parent(&usage.samples);
    let mut pending = vec![usage.daemon_pid];
    pending.extend_from_slice(root_pids);
    // A job can retain a descendant after its original parent disappears.
    for group in &usage.groups {
        pending.extend_from_slice(&group.pids);
    }
    let mut seen = HashSet::new();
    while let Some(pid) = pending.pop() {
        if seen.insert(pid) {
            if let Some(descendants) = children.remove(&pid) {
                pending.extend(descendants);
            }
        }
    }
    // Preserve the source order for tied groups and leave aggregate counters unchanged.
    usage.samples.retain(|s| seen.contains(&s.pid));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{ProcessGroupUsage, ResourceSample};

    fn sample(pid: u32, ppid: u32, started: u64) -> ResourceSample {
        ResourceSample {
            pid,
            ppid,
            started,
            private_resident_bytes: None,
            private_commit_bytes: None,
            pss_requested: None,
            pss_bytes: None,
            swap_pss_bytes: None,
            pss_sampled_at: None,
            memory_bytes: 32,
            cpu_percent: 1.5,
            read_bytes: 512,
            written_bytes: 256,
            app_instance: false,
        }
    }

    fn usage(samples: Vec<ResourceSample>) -> ResourceUsageResult {
        ResourceUsageResult {
            daemon_pid: 1,
            daemon_memory_bytes: 32,
            total_memory_bytes: 32,
            total_cpu_percent: 1.5,
            total_processes: 1,
            groups: vec![],
            samples,
        }
    }

    #[test]
    fn linux_memory_is_additive_and_distinguishes_zero_from_absence() {
        let mut row = sample(21, 20, 100);
        let legacy = serde_json::to_value(&row).unwrap();
        for field in ["pssRequested", "pssBytes", "swapPssBytes", "pssSampledAt"] {
            assert!(legacy.get(field).is_none());
        }
        assert_eq!(
            serde_json::from_value::<ResourceSample>(legacy).unwrap(),
            row
        );
        row.pss_requested = Some(true);
        let pending = serde_json::to_value(&row).unwrap();
        assert_eq!(pending["pssRequested"], true);
        assert!(pending.get("pssBytes").is_none());
        row.pss_bytes = Some(0);
        row.swap_pss_bytes = Some(1024);
        row.pss_sampled_at = Some(2000);
        let value = serde_json::to_value(&row).unwrap();
        assert_eq!(value["memoryBytes"], 32);
        assert_eq!(value["pssBytes"], 0);
        assert_eq!(value["swapPssBytes"], 1024);
        assert_eq!(value["pssSampledAt"], 2000);
        assert_eq!(
            serde_json::from_value::<ResourceSample>(value).unwrap(),
            row
        );
    }

    #[test]
    fn retains_roots_and_detached_jobs_without_reused_parents() {
        let mut report = usage(vec![
            sample(4, 3, 4),
            sample(1, 0, 1),
            sample(3, 2, 3),
            sample(2, 0, 2),
            sample(5, 2, 1),
            sample(6, 5, 6),
            sample(7, 99, 7),
            sample(8, 7, 8),
            sample(9, 1, 9),
            sample(10, 99, 1),
            sample(11, 12, 1),
            sample(12, 11, 1),
        ]);
        report.groups.push(ProcessGroupUsage {
            group_id: "job".into(),
            kind: "agent".into(),
            label: "worker".into(),
            root_pid: 99,
            process_count: 1,
            pids: vec![7],
            memory_bytes: 32,
            cpu_percent: 1.5,
        });
        let mut expected = report.clone();
        expected
            .samples
            .retain(|s| [1, 2, 3, 4, 7, 8, 9, 11, 12].contains(&s.pid));
        retain_owned(&mut report, &[2, 3, 2, 11, 99]);
        assert_eq!(report, expected);
    }

    #[test]
    fn stale_children_cannot_become_group_seeds() {
        let rows = vec![
            sample(2, 0, 10),
            sample(3, 2, 0),  // disappeared before start time was available
            sample(4, 2, 9),  // predates the current parent
            sample(5, 2, 10), // same second is possible
            sample(6, 2, 11),
            sample(7, 99, 11),
        ];
        let children = children_by_parent(&rows);
        assert_eq!(children.get(&2).unwrap(), &[5, 6]);
        assert!(!children.contains_key(&99));
    }

    #[test]
    fn bounds_the_wire_inventory_to_the_monitored_tree() {
        let mut report = usage((1..=4096).map(|pid| sample(pid, 0, 1)).collect());
        let before = serde_json::to_vec(&report).unwrap().len();
        retain_owned(&mut report, &[2, 3, 4]);
        let after = serde_json::to_vec(&report).unwrap().len();
        assert_eq!(report.samples.len(), 4);
        assert!(after * 100 < before);
        eprintln!("resource inventory bytes {before} -> {after}");
    }
}
