//! Native SQL AST formatter and high-speed tabular exporter (CSV, JSONL, Markdown).

use oxed_protocol::{ExportRowsResult, SqlFormatResult};
use serde_json::Value;
use sqlparser::dialect::{GenericDialect, MySqlDialect, PostgreSqlDialect, SQLiteDialect};
use sqlparser::parser::Parser;

/// Parses and pretty-prints SQL statements using `sqlparser` for deterministic formatting.
pub fn format_sql(sql: &str, dialect: Option<&str>) -> SqlFormatResult {
    let trimmed = sql.trim();
    if trimmed.is_empty() {
        return SqlFormatResult {
            ok: true,
            formatted: String::new(),
            statement_count: 0,
            error: None,
        };
    }

    let parsed = match dialect.unwrap_or("postgres").to_ascii_lowercase().as_str() {
        "mysql" | "mariadb" => Parser::parse_sql(&MySqlDialect {}, trimmed),
        "sqlite" => Parser::parse_sql(&SQLiteDialect {}, trimmed),
        "generic" => Parser::parse_sql(&GenericDialect {}, trimmed),
        _ => Parser::parse_sql(&PostgreSqlDialect {}, trimmed),
    };

    match parsed {
        Ok(stmts) => {
            let formatted = stmts
                .iter()
                .map(|stmt| pretty_break_clauses(&stmt.to_string()))
                .collect::<Vec<_>>()
                .join(";\n\n");
            let formatted = if formatted.is_empty() {
                formatted
            } else {
                format!("{formatted};")
            };
            SqlFormatResult {
                ok: true,
                formatted,
                statement_count: stmts.len(),
                error: None,
            }
        }
        Err(err) => SqlFormatResult {
            ok: false,
            formatted: sql.to_string(),
            statement_count: 0,
            error: Some(err.to_string()),
        },
    }
}

fn pretty_break_clauses(raw: &str) -> String {
    const CLAUSES: &[&str] = &[
        " FROM ",
        " WHERE ",
        " INNER JOIN ",
        " LEFT JOIN ",
        " RIGHT JOIN ",
        " FULL JOIN ",
        " CROSS JOIN ",
        " JOIN ",
        " GROUP BY ",
        " HAVING ",
        " ORDER BY ",
        " LIMIT ",
        " OFFSET ",
        " UNION ALL ",
        " UNION ",
        " SET ",
        " VALUES ",
        " RETURNING ",
    ];

    let mut out = raw.to_string();
    for clause in CLAUSES {
        let replacement = format!("\n{}", clause.trim_start());
        out = out.replace(clause, &replacement);
    }
    out
}

/// Formats query rows into `csv` (RFC 4180), `jsonl`, or `markdown` tables at native speed.
pub fn export_rows(columns: &[String], rows: &[Vec<Value>], format: &str) -> ExportRowsResult {
    match format.to_ascii_lowercase().as_str() {
        "csv" => {
            let mut out = String::with_capacity(rows.len().saturating_mul(64) + 128);
            out.push_str(
                &columns
                    .iter()
                    .map(|c| escape_csv_cell(c))
                    .collect::<Vec<_>>()
                    .join(","),
            );
            out.push('\n');
            for row in rows {
                let line = row
                    .iter()
                    .map(|v| escape_csv_cell(&value_to_cell(v)))
                    .collect::<Vec<_>>()
                    .join(",");
                out.push_str(&line);
                out.push('\n');
            }
            ExportRowsResult {
                ok: true,
                format: "csv".to_string(),
                row_count: rows.len(),
                content: out,
                error: None,
            }
        }
        "jsonl" | "ndjson" => {
            let mut out = String::with_capacity(rows.len().saturating_mul(96));
            for row in rows {
                let mut map = serde_json::Map::with_capacity(columns.len());
                for (idx, col) in columns.iter().enumerate() {
                    let val = row.get(idx).cloned().unwrap_or(Value::Null);
                    map.insert(col.clone(), val);
                }
                if let Ok(line) = serde_json::to_string(&Value::Object(map)) {
                    out.push_str(&line);
                    out.push('\n');
                }
            }
            ExportRowsResult {
                ok: true,
                format: "jsonl".to_string(),
                row_count: rows.len(),
                content: out,
                error: None,
            }
        }
        "markdown" | "md" => {
            let mut out = String::with_capacity(rows.len().saturating_mul(64) + 128);
            out.push('|');
            for col in columns {
                out.push(' ');
                out.push_str(&escape_md_cell(col));
                out.push_str(" |");
            }
            out.push('\n');
            out.push('|');
            for _ in columns {
                out.push_str(" --- |");
            }
            out.push('\n');
            for row in rows {
                out.push('|');
                for idx in 0..columns.len() {
                    let cell = row.get(idx).map(value_to_cell).unwrap_or_default();
                    out.push(' ');
                    out.push_str(&escape_md_cell(&cell));
                    out.push_str(" |");
                }
                out.push('\n');
            }
            ExportRowsResult {
                ok: true,
                format: "markdown".to_string(),
                row_count: rows.len(),
                content: out,
                error: None,
            }
        }
        other => ExportRowsResult {
            ok: false,
            format: other.to_string(),
            row_count: 0,
            content: String::new(),
            error: Some(format!("unsupported export format: {other}")),
        },
    }
}

fn value_to_cell(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn escape_csv_cell(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn escape_md_cell(s: &str) -> String {
    s.replace('|', "\\|").replace('\r', "").replace('\n', "<br>")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn formats_postgres_select_into_clauses() {
        let res = format_sql("select id, email from users where active = true order by id limit 10", Some("postgres"));
        assert!(res.ok);
        assert_eq!(res.statement_count, 1);
        assert!(res.formatted.contains("\nFROM users"));
        assert!(res.formatted.contains("\nWHERE active = true"));
        assert!(res.formatted.contains("\nLIMIT 10;"));
    }

    #[test]
    fn exports_csv_jsonl_and_markdown() {
        let cols = vec!["id".to_string(), "note".to_string()];
        let rows = vec![vec![json!(1), json!("hello, \"world\"")]];

        let csv = export_rows(&cols, &rows, "csv");
        assert!(csv.ok);
        assert_eq!(csv.content, "id,note\n1,\"hello, \"\"world\"\"\"\n");

        let jsonl = export_rows(&cols, &rows, "jsonl");
        assert!(jsonl.ok);
        assert!(jsonl.content.contains("\"id\":1"));

        let md = export_rows(&cols, &rows, "markdown");
        assert!(md.ok);
        assert!(md.content.contains("| id | note |"));
    }
}
