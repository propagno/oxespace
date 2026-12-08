//! Native SQL DDL Schema Introspector and Safe LIMIT Injector powered by `sqlparser` AST.

use oxed_protocol::{DdlColumnInfo, DdlSchemaResult, DdlTableInfo, SafeLimitResult};
use sqlparser::ast::{ColumnOption, Expr, Statement, Value as SqlValue};
use sqlparser::dialect::{GenericDialect, MySqlDialect, PostgreSqlDialect, SQLiteDialect};
use sqlparser::parser::Parser;

/// Extracts structured table & column definitions from `CREATE TABLE` DDL scripts.
pub fn extract_ddl_schema(sql: &str, dialect: Option<&str>) -> DdlSchemaResult {
    let parsed = parse_with_dialect(sql, dialect);
    match parsed {
        Ok(stmts) => {
            let mut tables = Vec::new();
            for stmt in stmts {
                if let Statement::CreateTable(ct) = stmt {
                    let table_name = ct.name.to_string();
                    let columns = ct
                        .columns
                        .into_iter()
                        .map(|col| {
                            let mut nullable = true;
                            let mut primary_key = false;
                            for opt in &col.options {
                                match opt.option {
                                    ColumnOption::NotNull => nullable = false,
                                    ColumnOption::Unique { is_primary, .. } if is_primary => {
                                        primary_key = true;
                                        nullable = false;
                                    }
                                    _ => {}
                                }
                            }
                            DdlColumnInfo {
                                name: col.name.value,
                                data_type: col.data_type.to_string(),
                                nullable,
                                primary_key,
                            }
                        })
                        .collect();
                    tables.push(DdlTableInfo {
                        table_name,
                        columns,
                    });
                }
            }
            DdlSchemaResult {
                ok: true,
                tables,
                error: None,
            }
        }
        Err(err) => DdlSchemaResult {
            ok: false,
            tables: Vec::new(),
            error: Some(err),
        },
    }
}

/// Safely injects or caps a `LIMIT` clause on a single `SELECT` query using the SQL AST
/// (preserving CTEs, ORDER BY, and existing smaller limits).
pub fn inject_safe_limit(sql: &str, max_rows: usize, dialect: Option<&str>) -> SafeLimitResult {
    let cap = max_rows.clamp(1, 100_000);
    let parsed = parse_with_dialect(sql, dialect);
    match parsed {
        Ok(mut stmts) => {
            if stmts.len() != 1 {
                return SafeLimitResult {
                    ok: true,
                    sql: sql.to_string(),
                    modified: false,
                    error: None,
                };
            }
            let mut modified = false;
            if let Statement::Query(ref mut query) = stmts[0] {
                let needs_cap = match &query.limit {
                    None => true,
                    Some(Expr::Value(SqlValue::Number(n, _))) => {
                        n.parse::<usize>().map(|v| v > cap).unwrap_or(true)
                    }
                    Some(_) => false,
                };
                if needs_cap {
                    query.limit = Some(Expr::Value(SqlValue::Number(cap.to_string(), false)));
                    modified = true;
                }
            }
            SafeLimitResult {
                ok: true,
                sql: stmts[0].to_string(),
                modified,
                error: None,
            }
        }
        Err(err) => SafeLimitResult {
            ok: false,
            sql: sql.to_string(),
            modified: false,
            error: Some(err),
        },
    }
}

fn parse_with_dialect(sql: &str, dialect: Option<&str>) -> Result<Vec<Statement>, String> {
    let trimmed = sql.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let res = match dialect.unwrap_or("postgres").to_ascii_lowercase().as_str() {
        "mysql" | "mariadb" => Parser::parse_sql(&MySqlDialect {}, trimmed),
        "sqlite" => Parser::parse_sql(&SQLiteDialect {}, trimmed),
        "generic" => Parser::parse_sql(&GenericDialect {}, trimmed),
        _ => Parser::parse_sql(&PostgreSqlDialect {}, trimmed),
    };
    res.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_create_table_schema() {
        let ddl = "CREATE TABLE public.accounts (id BIGINT PRIMARY KEY, email TEXT NOT NULL, bio TEXT);";
        let res = extract_ddl_schema(ddl, Some("postgres"));
        assert!(res.ok);
        assert_eq!(res.tables.len(), 1);
        assert_eq!(res.tables[0].table_name, "public.accounts");
        assert_eq!(res.tables[0].columns.len(), 3);
        assert!(res.tables[0].columns[0].primary_key);
        assert!(!res.tables[0].columns[1].nullable);
        assert!(res.tables[0].columns[2].nullable);
    }

    #[test]
    fn injects_and_caps_select_limit_safely() {
        let no_limit = inject_safe_limit("SELECT * FROM users ORDER BY id DESC", 200, Some("postgres"));
        assert!(no_limit.ok && no_limit.modified);
        assert!(no_limit.sql.ends_with("LIMIT 200"));

        let small_limit = inject_safe_limit("SELECT * FROM users LIMIT 10", 200, Some("postgres"));
        assert!(small_limit.ok && !small_limit.modified);

        let huge_limit = inject_safe_limit("SELECT * FROM users LIMIT 500000", 200, Some("postgres"));
        assert!(huge_limit.ok && huge_limit.modified);
        assert!(huge_limit.sql.ends_with("LIMIT 200"));
    }
}
