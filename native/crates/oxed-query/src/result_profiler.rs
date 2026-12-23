//! Tabular query result profiler (`oxed-query`).
//!
//! Computes per-column null rates, cardinality, value lengths, numeric
//! distribution statistics (`min`, `max`, `mean`, `p50`, `p95`, `std_dev`),
//! inferred semantic types, and structural/statistical anomaly flags from
//! JSON-encoded query result rows.

use serde_json::{json, Value};
use std::collections::HashSet;

/// Inferred semantic type of a query result column.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SemanticType {
    Uuid,
    IsoTimestamp,
    Email,
    Url,
    Json,
    Integer,
    Float,
    Boolean,
    Text,
    Empty,
}

impl SemanticType {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Uuid => "uuid",
            Self::IsoTimestamp => "isoTimestamp",
            Self::Email => "email",
            Self::Url => "url",
            Self::Json => "json",
            Self::Integer => "integer",
            Self::Float => "float",
            Self::Boolean => "boolean",
            Self::Text => "text",
            Self::Empty => "empty",
        }
    }
}

/// Category of anomaly detected in a profiled column.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AnomalyKind {
    /// Column has a null rate strictly greater than 50%.
    HighNullRate,
    /// Column has at least 2 non-null values and all of them are identical.
    ConstantColumn,
    /// Column mixes incompatible JSON value kinds (e.g. strings and numbers).
    MixedTypes,
    /// Numeric column contains statistical outliers.
    NumericOutliers,
}

impl AnomalyKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::HighNullRate => "highNullRate",
            Self::ConstantColumn => "constantColumn",
            Self::MixedTypes => "mixedTypes",
            Self::NumericOutliers => "numericOutliers",
        }
    }
}

/// An anomaly flag emitted for a single column.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColumnAnomaly {
    pub kind: AnomalyKind,
    pub message: String,
}

impl ColumnAnomaly {
    pub fn to_json(&self) -> Value {
        json!({
            "kind": self.kind.as_str(),
            "message": self.message,
        })
    }
}

/// Summary statistics computed over finite numeric values in a column.
#[derive(Debug, Clone, PartialEq)]
pub struct NumericStats {
    pub count: usize,
    pub min: f64,
    pub max: f64,
    pub mean: f64,
    pub p50: f64,
    pub p95: f64,
    pub std_dev: f64,
}

impl NumericStats {
    pub fn to_json(&self) -> Value {
        json!({
            "count": self.count,
            "min": self.min,
            "max": self.max,
            "mean": self.mean,
            "p50": self.p50,
            "p95": self.p95,
            "stdDev": self.std_dev,
        })
    }
}

/// Statistical and semantic profile for a single column.
#[derive(Debug, Clone, PartialEq)]
pub struct ColumnProfile {
    pub name: String,
    pub row_count: usize,
    pub non_null_count: usize,
    pub null_count: usize,
    pub null_rate: f64,
    pub distinct_count: usize,
    pub min_len: Option<usize>,
    pub max_len: Option<usize>,
    pub numeric_stats: Option<NumericStats>,
    pub semantic_type: SemanticType,
    pub anomalies: Vec<ColumnAnomaly>,
}

impl ColumnProfile {
    pub fn to_json(&self) -> Value {
        json!({
            "name": self.name,
            "rowCount": self.row_count,
            "nonNullCount": self.non_null_count,
            "nullCount": self.null_count,
            "nullRate": self.null_rate,
            "distinctCount": self.distinct_count,
            "minLen": self.min_len,
            "maxLen": self.max_len,
            "numericStats": self.numeric_stats.as_ref().map(NumericStats::to_json),
            "semanticType": self.semantic_type.as_str(),
            "anomalies": self.anomalies.iter().map(ColumnAnomaly::to_json).collect::<Vec<_>>(),
        })
    }
}

/// Complete profile for a tabular query result set.
#[derive(Debug, Clone, PartialEq)]
pub struct ResultProfile {
    pub row_count: usize,
    pub column_count: usize,
    pub columns: Vec<ColumnProfile>,
}

impl ResultProfile {
    pub fn to_json(&self) -> Value {
        json!({
            "rowCount": self.row_count,
            "columnCount": self.column_count,
            "columns": self.columns.iter().map(ColumnProfile::to_json).collect::<Vec<_>>(),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum CoarseKind {
    Number,
    Boolean,
    String,
    Object,
    Array,
}

/// Profiles a tabular query result set given column names and row vectors.
pub fn profile_result_set(columns: &[String], rows: &[Vec<Value>]) -> ResultProfile {
    let row_count = rows.len();
    let profiled_columns = columns
        .iter()
        .enumerate()
        .map(|(col_idx, name)| profile_column(name, col_idx, rows))
        .collect();

    ResultProfile {
        row_count,
        column_count: columns.len(),
        columns: profiled_columns,
    }
}

fn profile_column(name: &str, col_idx: usize, rows: &[Vec<Value>]) -> ColumnProfile {
    let row_count = rows.len();
    let mut null_count: usize = 0;
    let mut distinct_keys: HashSet<String> = HashSet::new();
    let mut coarse_kinds: HashSet<CoarseKind> = HashSet::new();
    let mut min_len: Option<usize> = None;
    let mut max_len: Option<usize> = None;
    let mut numeric_values: Vec<f64> = Vec::new();
    let mut value_types: Vec<SemanticType> = Vec::new();

    for row in rows {
        let cell = row.get(col_idx).unwrap_or(&Value::Null);
        if cell.is_null() {
            null_count += 1;
            continue;
        }

        distinct_keys.insert(canonical_key(cell));

        let char_len = value_char_len(cell);
        min_len = Some(min_len.map_or(char_len, |m| m.min(char_len)));
        max_len = Some(max_len.map_or(char_len, |m| m.max(char_len)));

        match cell {
            Value::Bool(_) => {
                coarse_kinds.insert(CoarseKind::Boolean);
                value_types.push(SemanticType::Boolean);
            }
            Value::Number(n) => {
                coarse_kinds.insert(CoarseKind::Number);
                if let Some(f) = n.as_f64() {
                    if f.is_finite() {
                        numeric_values.push(f);
                    }
                }
                if n.is_i64() || n.is_u64() {
                    value_types.push(SemanticType::Integer);
                } else {
                    value_types.push(SemanticType::Float);
                }
            }
            Value::String(s) => {
                coarse_kinds.insert(CoarseKind::String);
                value_types.push(classify_string_semantic(s));
            }
            Value::Object(_) => {
                coarse_kinds.insert(CoarseKind::Object);
                value_types.push(SemanticType::Json);
            }
            Value::Array(_) => {
                coarse_kinds.insert(CoarseKind::Array);
                value_types.push(SemanticType::Json);
            }
            Value::Null => {}
        }
    }

    let non_null_count = row_count.saturating_sub(null_count);
    let null_rate = if row_count == 0 {
        0.0
    } else {
        null_count as f64 / row_count as f64
    };
    let distinct_count = distinct_keys.len();
    let semantic_type = resolve_column_semantic_type(&value_types);

    let (numeric_stats, outlier_count) = compute_numeric_stats_and_outliers(&mut numeric_values);

    let mut anomalies = Vec::new();
    if row_count > 0 && null_rate > 0.5 {
        anomalies.push(ColumnAnomaly {
            kind: AnomalyKind::HighNullRate,
            message: format!(
                "Column '{}' is {:.1}% NULL ({}/{})",
                name,
                null_rate * 100.0,
                null_count,
                row_count
            ),
        });
    }
    if non_null_count >= 2 && distinct_count == 1 {
        anomalies.push(ColumnAnomaly {
            kind: AnomalyKind::ConstantColumn,
            message: format!(
                "Column '{}' has a single constant value across {} non-null rows",
                name, non_null_count
            ),
        });
    }
    if coarse_kinds.len() > 1 {
        anomalies.push(ColumnAnomaly {
            kind: AnomalyKind::MixedTypes,
            message: format!(
                "Column '{}' mixes {} distinct JSON value kinds",
                name,
                coarse_kinds.len()
            ),
        });
    }
    if outlier_count > 0 {
        anomalies.push(ColumnAnomaly {
            kind: AnomalyKind::NumericOutliers,
            message: format!(
                "Column '{}' contains {} numeric outlier(s)",
                name, outlier_count
            ),
        });
    }

    ColumnProfile {
        name: name.to_string(),
        row_count,
        non_null_count,
        null_count,
        null_rate,
        distinct_count,
        min_len,
        max_len,
        numeric_stats,
        semantic_type,
        anomalies,
    }
}

fn canonical_key(val: &Value) -> String {
    match val {
        Value::Null => "null".to_string(),
        Value::Bool(b) => format!("b:{}", b),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                format!("ni:{}", i)
            } else if let Some(u) = n.as_u64() {
                format!("nu:{}", u)
            } else if let Some(f) = n.as_f64() {
                // Normalize -0.0 to 0.0
                let normalized = if f == 0.0 { 0.0 } else { f };
                format!("nf:{:e}", normalized)
            } else {
                format!("nr:{}", n)
            }
        }
        Value::String(s) => format!("s:{}", s),
        Value::Array(_) | Value::Object(_) => format!("j:{}", val),
    }
}

fn value_char_len(val: &Value) -> usize {
    match val {
        Value::String(s) => s.chars().count(),
        other => other.to_string().chars().count(),
    }
}

fn resolve_column_semantic_type(types: &[SemanticType]) -> SemanticType {
    if types.is_empty() {
        return SemanticType::Empty;
    }
    let first = types[0];
    if types.iter().all(|&t| t == first) {
        return first;
    }
    if types
        .iter()
        .all(|t| matches!(t, SemanticType::Integer | SemanticType::Float))
    {
        return SemanticType::Float;
    }
    SemanticType::Text
}

fn classify_string_semantic(raw: &str) -> SemanticType {
    let s = raw.trim();
    if s.is_empty() {
        return SemanticType::Text;
    }
    if is_uuid(s) {
        return SemanticType::Uuid;
    }
    if is_iso_timestamp(s) {
        return SemanticType::IsoTimestamp;
    }
    if is_url(s) {
        return SemanticType::Url;
    }
    if is_email(s) {
        return SemanticType::Email;
    }
    if is_json_string(s) {
        return SemanticType::Json;
    }
    SemanticType::Text
}

fn is_uuid(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (idx, &b) in bytes.iter().enumerate() {
        if idx == 8 || idx == 13 || idx == 18 || idx == 23 {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

fn is_iso_timestamp(s: &str) -> bool {
    // Matches YYYY-MM-DD(T| )HH:MM:SS(.frac)?(Z|[+-]HH:?MM)?
    let bytes = s.as_bytes();
    if bytes.len() < 19 {
        return false;
    }
    if bytes[4] != b'-' || bytes[7] != b'-' || (bytes[10] != b'T' && bytes[10] != b't' && bytes[10] != b' ') {
        return false;
    }
    if bytes[13] != b':' || bytes[16] != b':' {
        return false;
    }
    let Some(year) = parse_digits(&bytes[0..4]) else { return false; };
    let Some(month) = parse_digits(&bytes[5..7]) else { return false; };
    let Some(day) = parse_digits(&bytes[8..10]) else { return false; };
    let Some(hour) = parse_digits(&bytes[11..13]) else { return false; };
    let Some(min) = parse_digits(&bytes[14..16]) else { return false; };
    let Some(sec) = parse_digits(&bytes[17..19]) else { return false; };

    if year == 0 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return false;
    }
    if hour > 23 || min > 59 || sec > 60 {
        return false;
    }

    let mut pos = 19;
    if pos < bytes.len() && bytes[pos] == b'.' {
        pos += 1;
        let frac_start = pos;
        while pos < bytes.len() && bytes[pos].is_ascii_digit() {
            pos += 1;
        }
        if pos == frac_start {
            return false;
        }
    }

    if pos == bytes.len() {
        return true;
    }

    match bytes[pos] {
        b'Z' | b'z' => pos + 1 == bytes.len(),
        b'+' | b'-' => {
            let tz = &bytes[pos + 1..];
            match tz.len() {
                4 => parse_digits(&tz[0..2]).is_some_and(|h| h <= 23)
                    && parse_digits(&tz[2..4]).is_some_and(|m| m <= 59),
                5 => tz[2] == b':'
                    && parse_digits(&tz[0..2]).is_some_and(|h| h <= 23)
                    && parse_digits(&tz[3..5]).is_some_and(|m| m <= 59),
                _ => false,
            }
        }
        _ => false,
    }
}

fn parse_digits(slice: &[u8]) -> Option<u32> {
    if slice.is_empty() || !slice.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let mut acc: u32 = 0;
    for &b in slice {
        acc = acc * 10 + (b - b'0') as u32;
    }
    Some(acc)
}

fn is_url(s: &str) -> bool {
    if s.chars().any(char::is_whitespace) {
        return false;
    }
    let rest = if let Some(r) = strip_ascii_prefix_ignore_case(s, "https://") {
        r
    } else if let Some(r) = strip_ascii_prefix_ignore_case(s, "http://") {
        r
    } else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    !host.is_empty() && !host.starts_with('.') && !host.ends_with('.')
}

fn strip_ascii_prefix_ignore_case<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() < prefix.len() {
        return None;
    }
    let (head, tail) = s.split_at(prefix.len());
    if head.eq_ignore_ascii_case(prefix) {
        Some(tail)
    } else {
        None
    }
}

fn is_email(s: &str) -> bool {
    if s.chars().any(char::is_whitespace) {
        return false;
    }
    let mut parts = s.split('@');
    let Some(local) = parts.next() else { return false; };
    let Some(domain) = parts.next() else { return false; };
    if parts.next().is_some() || local.is_empty() || domain.is_empty() {
        return false;
    }
    if local.starts_with('.') || local.ends_with('.') || local.contains("..") {
        return false;
    }
    let labels: Vec<&str> = domain.split('.').collect();
    if labels.len() < 2 {
        return false;
    }
    let tld = labels[labels.len() - 1];
    if tld.len() < 2 || !tld.chars().all(|c| c.is_ascii_alphabetic()) {
        return false;
    }
    labels.iter().all(|label| {
        !label.is_empty()
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-')
    })
}

fn is_json_string(s: &str) -> bool {
    let looks_structured =
        (s.starts_with('{') && s.ends_with('}')) || (s.starts_with('[') && s.ends_with(']'));
    if !looks_structured {
        return false;
    }
    serde_json::from_str::<Value>(s).is_ok()
}

fn compute_numeric_stats_and_outliers(values: &mut [f64]) -> (Option<NumericStats>, usize) {
    if values.is_empty() {
        return (None, 0);
    }
    values.sort_by(|a, b| a.total_cmp(b));

    let count = values.len();
    let min = values[0];
    let max = values[count - 1];
    let sum: f64 = values.iter().sum();
    let mean = sum / count as f64;
    let variance = values
        .iter()
        .map(|v| {
            let d = v - mean;
            d * d
        })
        .sum::<f64>()
        / count as f64;
    let std_dev = variance.sqrt();

    let p50 = percentile_sorted(values, 0.50);
    let p95 = percentile_sorted(values, 0.95);

    let outlier_count = if count >= 4 {
        let q1 = percentile_sorted(values, 0.25);
        let q3 = percentile_sorted(values, 0.75);
        let iqr = q3 - q1;
        if iqr > 0.0 {
            let lower = q1 - 1.5 * iqr;
            let upper = q3 + 1.5 * iqr;
            values.iter().filter(|&&v| v < lower || v > upper).count()
        } else {
            let deviating = values.iter().filter(|&&v| v != q1).count();
            if deviating > 0 && deviating * 4 <= count {
                deviating
            } else {
                0
            }
        }
    } else {
        0
    };

    (
        Some(NumericStats {
            count,
            min,
            max,
            mean,
            p50,
            p95,
            std_dev,
        }),
        outlier_count,
    )
}

/// Linearly interpolated percentile (R-7 method) over a non-empty sorted slice.
fn percentile_sorted(sorted: &[f64], p: f64) -> f64 {
    debug_assert!(!sorted.is_empty());
    if sorted.len() == 1 {
        return sorted[0];
    }
    let clamped = p.clamp(0.0, 1.0);
    let rank = clamped * (sorted.len() - 1) as f64;
    let lo = rank.floor() as usize;
    let hi = rank.ceil() as usize;
    let frac = rank - lo as f64;
    sorted[lo] + frac * (sorted[hi] - sorted[lo])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infers_all_semantic_types_accurately() {
        let columns: Vec<String> = vec![
            "id",
            "created_at",
            "email",
            "website",
            "payload",
            "raw_json",
            "age",
            "score",
            "active",
            "note",
            "empty_col",
        ]
        .into_iter()
        .map(str::to_string)
        .collect();

        let rows = vec![
            vec![
                json!("550e8400-e29b-41d4-a716-446655440000"),
                json!("2026-01-15T10:30:00Z"),
                json!("alice@example.com"),
                json!("https://oxespace.dev/docs"),
                json!({"k": 1}),
                json!("{\"nested\":true}"),
                json!(30),
                json!(98.5),
                json!(true),
                json!("hello"),
                Value::Null,
            ],
            vec![
                json!("6ba7b810-9dad-11d1-80b4-00c04fd430c8"),
                json!("2026-02-20 14:45:12.123+02:00"),
                json!("bob.smith@sub.domain.org"),
                json!("http://localhost:8080/health"),
                json!([1, 2, 3]),
                json!("[1, 2, 3]"),
                json!(42),
                json!(100), // int + float resolves to Float
                json!(false),
                json!("world!"),
                Value::Null,
            ],
        ];

        let profile = profile_result_set(&columns, &rows);
        assert_eq!(profile.row_count, 2);
        assert_eq!(profile.column_count, 11);

        let types: Vec<SemanticType> = profile.columns.iter().map(|c| c.semantic_type).collect();
        assert_eq!(
            types,
            vec![
                SemanticType::Uuid,
                SemanticType::IsoTimestamp,
                SemanticType::Email,
                SemanticType::Url,
                SemanticType::Json,
                SemanticType::Json,
                SemanticType::Integer,
                SemanticType::Float,
                SemanticType::Boolean,
                SemanticType::Text,
                SemanticType::Empty,
            ]
        );

        let note = &profile.columns[9];
        assert_eq!(note.min_len, Some(5));
        assert_eq!(note.max_len, Some(6));
        assert_eq!(note.distinct_count, 2);
        assert_eq!(note.null_count, 0);

        // Verify camelCase JSON structure
        let json_out = profile.to_json();
        assert_eq!(json_out["rowCount"], 2);
        assert_eq!(json_out["columns"][0]["semanticType"], "uuid");
        assert_eq!(json_out["columns"][1]["semanticType"], "isoTimestamp");
    }

    #[test]
    fn computes_numeric_stats_and_percentiles_accurately() {
        let columns = vec!["latency_ms".to_string()];
        // 1..=20
        let rows: Vec<Vec<Value>> = (1..=20).map(|v| vec![json!(v)]).collect();

        let profile = profile_result_set(&columns, &rows);
        let col = &profile.columns[0];
        let stats = col.numeric_stats.as_ref().expect("numeric stats");

        assert_eq!(stats.count, 20);
        assert!((stats.min - 1.0).abs() < 1e-9);
        assert!((stats.max - 20.0).abs() < 1e-9);
        assert!((stats.mean - 10.5).abs() < 1e-9);
        // Linear interpolation: rank = 0.5 * 19 = 9.5 -> 10.5
        assert!((stats.p50 - 10.5).abs() < 1e-9);
        // Linear interpolation: rank = 0.95 * 19 = 18.05 -> 19.05
        assert!((stats.p95 - 19.05).abs() < 1e-9);
        assert!(col.anomalies.is_empty());
    }

    #[test]
    fn detects_all_four_anomaly_kinds() {
        let columns: Vec<String> = vec!["mostly_null", "constant", "mixed", "with_outlier"]
            .into_iter()
            .map(str::to_string)
            .collect();

        let rows = vec![
            vec![Value::Null, json!("v1"), json!(10), json!(10)],
            vec![Value::Null, json!("v1"), json!("oops"), json!(11)],
            vec![Value::Null, json!("v1"), json!(true), json!(12)],
            vec![Value::Null, json!("v1"), json!(20), json!(13)],
            vec![json!("ok"), json!("v1"), json!(30), json!(14)],
            vec![Value::Null, json!("v1"), json!(40), json!(9999)],
        ];

        let profile = profile_result_set(&columns, &rows);

        assert!(profile.columns[0]
            .anomalies
            .iter()
            .any(|a| a.kind == AnomalyKind::HighNullRate));
        assert!(profile.columns[0].null_rate > 0.8);

        assert!(profile.columns[1]
            .anomalies
            .iter()
            .any(|a| a.kind == AnomalyKind::ConstantColumn));

        assert!(profile.columns[2]
            .anomalies
            .iter()
            .any(|a| a.kind == AnomalyKind::MixedTypes));

        assert!(profile.columns[3]
            .anomalies
            .iter()
            .any(|a| a.kind == AnomalyKind::NumericOutliers));
    }

    #[test]
    fn handles_empty_result_set_and_ragged_rows_safely() {
        let columns = vec!["a".to_string(), "b".to_string()];
        let empty = profile_result_set(&columns, &[]);
        assert_eq!(empty.row_count, 0);
        assert_eq!(empty.columns[0].semantic_type, SemanticType::Empty);
        assert_eq!(empty.columns[0].null_rate, 0.0);
        assert!(empty.columns[0].anomalies.is_empty());

        // Ragged row missing column `b`
        let ragged = profile_result_set(&columns, &[vec![json!(1)], vec![json!(2), json!(3)]]);
        assert_eq!(ragged.columns[1].null_count, 1);
        assert_eq!(ragged.columns[1].non_null_count, 1);
        assert!((ragged.columns[1].null_rate - 0.5).abs() < 1e-9);
        // Exactly 50% is not >50%
        assert!(ragged.columns[1].anomalies.is_empty());
    }
}
