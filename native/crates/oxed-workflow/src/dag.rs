//! Topological wave planner with cycle detection, disjoint `mutation_scope` scheduling,
//! and critical-path duration estimation (`oxed-workflow`).

use oxed_protocol::{WorkflowPlanResult, WorkflowTaskSpec, WorkflowWave};
use std::collections::{HashMap, HashSet};

/// Plans parallel execution waves over a DAG of tasks.
/// Guarantees that:
/// 1. All `depends_on` edges are respected (or returns an explicit cycle/missing-dependency error).
/// 2. No two tasks in the same wave touch an overlapping `mutation_scope` path.
/// 3. Computes sequential vs parallel critical-path estimated durations.
pub fn plan_execution_waves(tasks: &[WorkflowTaskSpec]) -> WorkflowPlanResult {
    if tasks.is_empty() {
        return WorkflowPlanResult {
            ok: true,
            waves: Vec::new(),
            critical_path: Vec::new(),
            sequential_ms: 0,
            parallel_ms: 0,
            error: None,
        };
    }

    let mut by_id: HashMap<&str, &WorkflowTaskSpec> = HashMap::with_capacity(tasks.len());
    for t in tasks {
        if by_id.insert(t.id.as_str(), t).is_some() {
            return err_plan(format!("duplicate task id '{}'", t.id));
        }
    }

    // Validate dependencies exist and build adjacency/in-degree tables
    let mut in_degree: HashMap<&str, usize> = HashMap::with_capacity(tasks.len());
    let mut dependents: HashMap<&str, Vec<&str>> = HashMap::with_capacity(tasks.len());
    for t in tasks {
        in_degree.insert(t.id.as_str(), t.depends_on.len());
        dependents.entry(t.id.as_str()).or_default();
    }
    for t in tasks {
        for dep in &t.depends_on {
            if !by_id.contains_key(dep.as_str()) {
                return err_plan(format!(
                    "task '{}' depends on unknown task '{}'",
                    t.id, dep
                ));
            }
            dependents
                .entry(dep.as_str())
                .or_default()
                .push(t.id.as_str());
        }
    }

    // Kahn's algorithm with disjoint mutation_scope conflict splitting per wave
    let mut waves: Vec<WorkflowWave> = Vec::new();
    let mut completed: HashSet<&str> = HashSet::with_capacity(tasks.len());
    let mut ready: Vec<&str> = in_degree
        .iter()
        .filter_map(|(&id, &deg)| if deg == 0 { Some(id) } else { None })
        .collect();
    ready.sort_unstable();

    while !ready.is_empty() {
        let mut wave_tasks: Vec<String> = Vec::new();
        let mut used_scopes: HashSet<String> = HashSet::new();
        let mut deferred: Vec<&str> = Vec::new();

        for id in ready {
            let spec = by_id[id];
            let conflicts = spec
                .mutation_scope
                .iter()
                .any(|s| used_scopes.contains(&normalize_scope(s)));
            if conflicts {
                deferred.push(id);
            } else {
                for s in &spec.mutation_scope {
                    used_scopes.insert(normalize_scope(s));
                }
                wave_tasks.push(id.to_string());
            }
        }

        let wave_ms = wave_tasks
            .iter()
            .map(|id| by_id[id.as_str()].estimated_ms)
            .max()
            .unwrap_or(0);

        let mut next_ready = deferred;
        for id in &wave_tasks {
            completed.insert(by_id[id.as_str()].id.as_str());
            if let Some(children) = dependents.get(id.as_str()) {
                for &child in children {
                    let deg = in_degree.get_mut(child).unwrap();
                    *deg = deg.saturating_sub(1);
                    if *deg == 0 {
                        next_ready.push(child);
                    }
                }
            }
        }
        next_ready.sort_unstable();
        next_ready.dedup();

        waves.push(WorkflowWave {
            index: waves.len() + 1,
            task_ids: wave_tasks,
            estimated_ms: wave_ms,
        });
        ready = next_ready;
    }

    if completed.len() != tasks.len() {
        let mut stuck: Vec<&str> = tasks
            .iter()
            .filter(|t| !completed.contains(t.id.as_str()))
            .map(|t| t.id.as_str())
            .collect();
        stuck.sort_unstable();
        return err_plan(format!(
            "dependency cycle detected involving: {}",
            stuck.join(", ")
        ));
    }

    // Critical path via longest-path DP over topological order
    let mut best_ms: HashMap<&str, u64> = HashMap::with_capacity(tasks.len());
    let mut prev_node: HashMap<&str, Option<&str>> = HashMap::with_capacity(tasks.len());
    for wave in &waves {
        for id in &wave.task_ids {
            let spec = by_id[id.as_str()];
            let mut best_parent: Option<&str> = None;
            let mut best_parent_ms: u64 = 0;
            for dep in &spec.depends_on {
                let dep_ms = *best_ms.get(dep.as_str()).unwrap_or(&0);
                if dep_ms >= best_parent_ms {
                    best_parent_ms = dep_ms;
                    best_parent = Some(by_id[dep.as_str()].id.as_str());
                }
            }
            best_ms.insert(spec.id.as_str(), best_parent_ms + spec.estimated_ms);
            prev_node.insert(spec.id.as_str(), best_parent);
        }
    }

    let mut end_node = best_ms
        .iter()
        .max_by_key(|(_, &ms)| ms)
        .map(|(&id, _)| id);
    let mut critical_path = Vec::new();
    while let Some(id) = end_node {
        critical_path.push(id.to_string());
        end_node = prev_node.get(id).copied().flatten();
    }
    critical_path.reverse();

    let sequential_ms = tasks.iter().map(|t| t.estimated_ms).sum();
    let parallel_ms = waves.iter().map(|w| w.estimated_ms).sum();

    WorkflowPlanResult {
        ok: true,
        waves,
        critical_path,
        sequential_ms,
        parallel_ms,
        error: None,
    }
}

fn normalize_scope(s: &str) -> String {
    s.trim().replace('\\', "/").to_ascii_lowercase()
}

fn err_plan(msg: String) -> WorkflowPlanResult {
    WorkflowPlanResult {
        ok: false,
        waves: Vec::new(),
        critical_path: Vec::new(),
        sequential_ms: 0,
        parallel_ms: 0,
        error: Some(msg),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(id: &str, deps: &[&str], scope: &[&str], ms: u64) -> WorkflowTaskSpec {
        WorkflowTaskSpec {
            id: id.to_string(),
            depends_on: deps.iter().map(|s| s.to_string()).collect(),
            mutation_scope: scope.iter().map(|s| s.to_string()).collect(),
            estimated_ms: ms,
        }
    }

    #[test]
    fn groups_disjoint_tasks_into_parallel_waves_and_splits_conflicts() {
        let tasks = vec![
            task("T1", &[], &["src/a.ts"], 100),
            task("T2", &[], &["src/b.ts"], 150),
            task("T3", &[], &["src/a.ts"], 80), // conflicts with T1 -> deferred to wave 2
            task("T4", &["T1", "T2"], &["src/c.ts"], 200),
        ];
        let plan = plan_execution_waves(&tasks);
        assert!(plan.ok);
        assert_eq!(plan.waves[0].task_ids, vec!["T1", "T2"]);
        assert!(plan.waves[1].task_ids.contains(&"T3".to_string()));
        assert!(plan.waves[1].task_ids.contains(&"T4".to_string()));
        assert_eq!(plan.sequential_ms, 530);
        assert_eq!(plan.parallel_ms, 350);
    }

    #[test]
    fn detects_dependency_cycles() {
        let tasks = vec![
            task("A", &["B"], &[], 10),
            task("B", &["A"], &[], 10),
        ];
        let plan = plan_execution_waves(&tasks);
        assert!(!plan.ok);
        assert!(plan.error.unwrap().contains("cycle"));
    }
}
