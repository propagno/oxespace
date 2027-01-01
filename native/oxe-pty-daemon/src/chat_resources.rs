//! Share one identity-checked process tree across groups and monitor scoping.
use crate::protocol::ProcessGroupUsage;
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub(crate) struct ProcessTree {
    children: HashMap<u32, Vec<u32>>,
}

impl ProcessTree {
    // Match accountResources. An older child cannot belong to a reused parent PID.
    pub fn link(&mut self, pid: u32, parent: u32, started: u64, parent_started: Option<u64>) {
        if parent_started.is_some_and(|start| start <= started) {
            self.children.entry(parent).or_default().push(pid);
        }
    }

    pub fn descendants(&self, mut pending: Vec<u32>) -> HashSet<u32> {
        let mut seen = HashSet::new();
        while let Some(pid) = pending.pop() {
            if seen.insert(pid) {
                if let Some(children) = self.children.get(&pid) {
                    pending.extend_from_slice(children);
                }
            }
        }
        seen
    }

    pub fn owned(
        &self,
        daemon_pid: u32,
        roots: &[u32],
        groups: &[ProcessGroupUsage],
    ) -> HashSet<u32> {
        let mut seeds = vec![daemon_pid];
        seeds.extend_from_slice(roots);
        // A job can retain a descendant after its original parent disappears.
        for group in groups {
            seeds.extend_from_slice(&group.pids);
        }
        self.descendants(seeds)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::{ResourceSample, ResourceUsageResult};

    fn tree(samples: &[ResourceSample]) -> ProcessTree {
        let starts: HashMap<_, _> = samples.iter().map(|s| (s.pid, s.started)).collect();
        let mut tree = ProcessTree::default();
        for s in samples {
            tree.link(s.pid, s.ppid, s.started, starts.get(&s.ppid).copied());
        }
        tree
    }

    fn retain_owned(report: &mut ResourceUsageResult, roots: &[u32]) {
        let ids = tree(&report.samples).owned(report.daemon_pid, roots, &report.groups);
        report.samples.retain(|s| ids.contains(&s.pid));
    }

    fn sample(pid: u32, ppid: u32, started: u64) -> ResourceSample {
        ResourceSample {
            agent_role: None,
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
            timings: None,
        }
    }

    #[test]
    fn linux_memory_is_additive_and_distinguishes_zero_from_absence() {
        let mut row = sample(21, 20, 100);
        let legacy = serde_json::to_value(&row).unwrap();
        assert!(legacy.get("agentRole").is_none());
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
        let children = tree(&rows).children;
        assert_eq!(children.get(&2).unwrap(), &[5, 6]);
        assert!(!children.contains_key(&99));
    }

    #[test]
    fn overlapping_groups_share_the_same_edges_only_within_one_inventory() {
        let first = tree(&[
            sample(10, 1, 2),
            sample(11, 10, 3),
            sample(12, 11, 4),
            sample(13, 10, 5),
            sample(14, 10, 1),
        ]);
        assert_eq!(first.descendants(vec![11]), HashSet::from([11, 12]));
        let all = HashSet::from([10, 11, 12, 13]);
        assert_eq!(first.descendants(vec![10, 10]), all);
        assert_eq!(first.owned(10, &[11], &[]), all);
        // The root PID is reused, and a new child arrived. The previous
        // descendants must not be inherited, even if they kept their PPID.
        let next = tree(&[
            sample(10, 1, 6),
            sample(11, 10, 3),
            sample(12, 11, 4),
            sample(15, 10, 6),
        ]);
        assert_eq!(next.descendants(vec![10]), HashSet::from([10, 15]));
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
