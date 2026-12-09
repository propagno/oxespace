//! Native PostgreSQL `EXPLAIN (FORMAT JSON)` query plan analyzer (`oxed-query`).
//! Extracts total cost, execution time, sequential scans, nested loops, and optimization warnings.

use oxed_protocol::{ExplainNodeSummary, ExplainPlanResult};
use serde_json::Value;

/// Analyzes a PostgreSQL `EXPLAIN (FORMAT JSON)` output string into structured metrics and warnings.
pub fn analyze_explain_plan(plan_json: &str) -> ExplainPlanResult {
    let parsed: Value = match serde_json::from_str(plan_json) {
        Ok(v) => v,
        Err(err) => {
            return ExplainPlanResult {
                ok: false,
                total_cost: 0.0,
                execution_time_ms: None,
                planning_time_ms: None,
                seq_scans: Vec::new(),
                warnings: Vec::new(),
                nodes: Vec::new(),
                error: Some(format!("invalid explain JSON: {err}")),
            };
        }
    };

    let root_obj = match &parsed {
        Value::Array(arr) => arr.first(),
        Value::Object(_) => Some(&parsed),
        _ => None,
    };

    let Some(root) = root_obj.and_then(|v| v.as_object()) else {
        return ExplainPlanResult {
            ok: false,
            total_cost: 0.0,
            execution_time_ms: None,
            planning_time_ms: None,
            seq_scans: Vec::new(),
            warnings: Vec::new(),
            nodes: Vec::new(),
            error: Some("missing root plan object".to_string()),
        };
    };

    let execution_time_ms = root.get("Execution Time").and_then(|v| v.as_f64());
    let planning_time_ms = root.get("Planning Time").and_then(|v| v.as_f64());

    let mut nodes = Vec::new();
    let mut seq_scans = Vec::new();
    let mut warnings = Vec::new();

    if let Some(plan) = root.get("Plan") {
        walk_plan_node(plan, 0, &mut nodes, &mut seq_scans, &mut warnings);
    }

    let total_cost = nodes.first().map(|n| n.total_cost).unwrap_or(0.0);

    ExplainPlanResult {
        ok: true,
        total_cost,
        execution_time_ms,
        planning_time_ms,
        seq_scans,
        warnings,
        nodes,
        error: None,
    }
}

fn walk_plan_node(
    node: &Value,
    depth: usize,
    nodes: &mut Vec<ExplainNodeSummary>,
    seq_scans: &mut Vec<String>,
    warnings: &mut Vec<String>,
) {
    let Some(obj) = node.as_object() else {
        return;
    };
    let node_type = obj
        .get("Node Type")
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown")
        .to_string();
    let relation = obj
        .get("Relation Name")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let total_cost = obj
        .get("Total Cost")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let plan_rows = obj
        .get("Plan Rows")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let actual_rows = obj.get("Actual Rows").and_then(|v| v.as_u64());
    let actual_time_ms = obj.get("Actual Total Time").and_then(|v| v.as_f64());

    if node_type == "Seq Scan" {
        if let Some(ref rel) = relation {
            if !seq_scans.contains(rel) {
                seq_scans.push(rel.clone());
            }
            if plan_rows >= 10_000 || actual_rows.unwrap_or(0) >= 10_000 {
                warnings.push(format!(
                    "Sequential scan on large table '{rel}' (~{} rows) — consider adding an index",
                    actual_rows.unwrap_or(plan_rows)
                ));
            }
        }
    }

    if node_type == "Nested Loop" && actual_rows.unwrap_or(plan_rows) >= 50_000 {
        warnings.push(format!(
            "High-cardinality Nested Loop (~{} rows) may benefit from Hash/Merge Join or indexes",
            actual_rows.unwrap_or(plan_rows)
        ));
    }

    if let Some(actual) = actual_rows {
        if plan_rows > 0 && actual > plan_rows.saturating_mul(20) && actual >= 1_000 {
            warnings.push(format!(
                "Row estimate mismatch on {node_type}: planned {plan_rows}, actual {actual} — consider ANALYZE"
            ));
        }
    }

    nodes.push(ExplainNodeSummary {
        depth,
        node_type,
        relation,
        total_cost,
        plan_rows,
        actual_rows,
        actual_time_ms,
    });

    if let Some(children) = obj.get("Plans").and_then(|v| v.as_array()) {
        for child in children {
            walk_plan_node(child, depth + 1, nodes, seq_scans, warnings);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_large_seq_scan_and_row_mismatch() {
        let json = r#"[{
            "Planning Time": 0.42,
            "Execution Time": 128.5,
            "Plan": {
                "Node Type": "Seq Scan",
                "Relation Name": "audit_logs",
                "Total Cost": 4520.25,
                "Plan Rows": 100,
                "Actual Rows": 50000,
                "Actual Total Time": 120.1
            }
        }]"#;
        let res = analyze_explain_plan(json);
        assert!(res.ok);
        assert_eq!(res.seq_scans, vec!["audit_logs"]);
        assert!(res.warnings.len() >= 2);
        assert_eq!(res.execution_time_ms, Some(128.5));
    }
}
