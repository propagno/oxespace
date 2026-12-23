//! Native SQL AST engine (`sqlparser-rs`) for OxeQuery (Wave G1).
//! Provides accurate PostgreSQL/ANSI statement splitting (handling `$$` dollar quotes, nested comments,
//! and string escapes), read-only vs mutating vs DDL classification, and referenced table extraction.

pub mod conn_profile;
pub mod explain;
pub mod format;
pub mod mongo_wire;
pub mod pg_introspect;
pub mod postgres;
pub mod query_planner;
pub mod result_profiler;
pub mod schema;
pub mod schema_diff;
pub mod tunnel;
pub use conn_profile::{
    parse_connection_url, scrub_connection_url, validate_connection_profile, ConnectionDialect,
    ConnectionHost, ConnectionProfile, ConnectionUrlError, ConnectionValidationReport, TlsConfig,
    TlsMode, ValidationIssue, ValidationSeverity,
};
pub use explain::analyze_explain_plan;
pub use format::{export_rows, format_sql};
pub use mongo_wire::{
    decode_bson_document, decode_op_msg, encode_bson_document, encode_op_msg, mongo_run_command,
    BsonDocument, BsonValue, OpMsgFrame, OP_MSG_OPCODE,
};
pub use pg_introspect::{
    list_columns_sql, list_indexes_sql, list_schemas_sql, list_tables_sql, quote_pg_ident,
};
pub use postgres::execute_pg_query;
pub use query_planner::{
    plan_safe_query, split_sql_statements, ParameterKind, QueryParameter, QueryPlanOptions,
    QueryPlanResult, SafetyFinding, SafetySeverity, SplitStatement, SqlDialect, StatementClass,
};
pub use result_profiler::{
    profile_result_set, AnomalyKind, ColumnAnomaly, ColumnProfile, NumericStats, ResultProfile,
    SemanticType,
};
pub use schema::{extract_ddl_schema, inject_safe_limit};
pub use schema_diff::{
    diff_schemas, generate_migration_sql, quote_ident, ColumnDef, ForeignKeyDef, IndexDef,
    MigrationRisk, MigrationScript, MigrationStatement, MigrationStep, SchemaChange, SchemaDiff,
    SchemaDiffSummary, SchemaSnapshot, TableDef,
};
pub use tunnel::{start_tcp_tunnel, TcpTunnelHandle};

use oxed_protocol::{SqlAnalysisResult, SqlStatementInfo};
use sqlparser::ast::{SetExpr, Statement, TableFactor};
use sqlparser::dialect::{GenericDialect, PostgreSqlDialect, SQLiteDialect};
use sqlparser::parser::Parser;

fn classify_statement(stmt: &Statement) -> (&'static str, bool) {
    match stmt {
        Statement::Query(_)
        | Statement::Explain { .. }
        | Statement::ExplainTable { .. }
        | Statement::ShowTables { .. }
        | Statement::ShowColumns { .. }
        | Statement::ShowVariable { .. }
        | Statement::ShowVariables { .. }
        | Statement::ShowCreate { .. }
        | Statement::ShowFunctions { .. }
        | Statement::ShowStatus { .. }
        | Statement::ShowCollation { .. } => ("read", true),

        Statement::Insert(_)
        | Statement::Update { .. }
        | Statement::Delete(_)
        | Statement::Merge { .. }
        | Statement::Copy { .. } => ("dml", false),

        Statement::CreateTable(_)
        | Statement::CreateView { .. }
        | Statement::CreateIndex(_)
        | Statement::CreateSchema { .. }
        | Statement::CreateDatabase { .. }
        | Statement::CreateFunction { .. }
        | Statement::CreateRole { .. }
        | Statement::CreateSequence { .. }
        | Statement::CreateTrigger { .. }
        | Statement::CreateType { .. }
        | Statement::AlterTable { .. }
        | Statement::AlterIndex { .. }
        | Statement::AlterView { .. }
        | Statement::AlterRole { .. }
        | Statement::Drop { .. }
        | Statement::DropFunction { .. }
        | Statement::DropTrigger { .. }
        | Statement::Truncate { .. } => ("ddl", false),

        Statement::StartTransaction { .. }
        | Statement::Commit { .. }
        | Statement::Rollback { .. }
        | Statement::Savepoint { .. }
        | Statement::ReleaseSavepoint { .. } => ("tx", false),

        _ => ("other", false),
    }
}

fn collect_tables_from_query(query: &sqlparser::ast::Query, out: &mut Vec<String>) {
    if let SetExpr::Select(select) = query.body.as_ref() {
        for table in &select.from {
            if let TableFactor::Table { name, .. } = &table.relation {
                out.push(name.to_string());
            }
            for join in &table.joins {
                if let TableFactor::Table { name, .. } = &join.relation {
                    out.push(name.to_string());
                }
            }
        }
    }
}

fn collect_tables(stmt: &Statement) -> Vec<String> {
    let mut tables = Vec::new();
    match stmt {
        Statement::Query(q) => collect_tables_from_query(q, &mut tables),
        Statement::Insert(ins) => tables.push(ins.table_name.to_string()),
        Statement::Update { table, .. } => {
            if let TableFactor::Table { name, .. } = &table.relation {
                tables.push(name.to_string());
            }
        }
        Statement::Delete(del) => {
            for t in &del.tables {
                tables.push(t.to_string());
            }
            match &del.from {
                sqlparser::ast::FromTable::WithFromKeyword(items)
                | sqlparser::ast::FromTable::WithoutKeyword(items) => {
                    for item in items {
                        if let TableFactor::Table { name, .. } = &item.relation {
                            tables.push(name.to_string());
                        }
                    }
                }
            }
        }
        Statement::CreateTable(ct) => tables.push(ct.name.to_string()),
        Statement::AlterTable { name, .. } => tables.push(name.to_string()),
        Statement::Drop { names, .. } => {
            for n in names {
                tables.push(n.to_string());
            }
        }
        Statement::Truncate { table_names, .. } => {
            for t in table_names {
                tables.push(t.name.to_string());
            }
        }
        _ => {}
    }
    tables.sort();
    tables.dedup();
    tables
}

/// Parses SQL using `sqlparser-rs` for the requested dialect (`postgres`, `sqlite`, or `generic`).
pub fn analyze_sql(sql: &str, dialect: Option<&str>) -> SqlAnalysisResult {
    let parsed = match dialect.unwrap_or("postgres").to_ascii_lowercase().as_str() {
        "sqlite" => Parser::parse_sql(&SQLiteDialect {}, sql),
        "generic" => Parser::parse_sql(&GenericDialect {}, sql),
        _ => Parser::parse_sql(&PostgreSqlDialect {}, sql),
    };

    match parsed {
        Ok(stmts) => {
            let mut statements = Vec::with_capacity(stmts.len());
            let mut all_read_only = !stmts.is_empty();
            for stmt in &stmts {
                let (kind, read_only) = classify_statement(stmt);
                if !read_only {
                    all_read_only = false;
                }
                statements.push(SqlStatementInfo {
                    kind: kind.to_string(),
                    read_only,
                    tables: collect_tables(stmt),
                    sql: stmt.to_string(),
                });
            }
            SqlAnalysisResult {
                valid: true,
                read_only: all_read_only,
                statements,
                error: None,
            }
        }
        Err(err) => SqlAnalysisResult {
            valid: false,
            read_only: false,
            statements: Vec::new(),
            error: Some(err.to_string()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_postgres_select_and_extracts_tables() {
        let res = analyze_sql(
            "SELECT u.id, o.total FROM public.users u JOIN orders o ON o.user_id = u.id WHERE u.active = true;",
            Some("postgres"),
        );
        assert!(res.valid);
        assert!(res.read_only);
        assert_eq!(res.statements.len(), 1);
        assert_eq!(res.statements[0].kind, "read");
        assert_eq!(res.statements[0].tables, vec!["orders", "public.users"]);
    }

    #[test]
    fn classifies_dml_and_ddl_as_non_read_only() {
        let res = analyze_sql(
            "SELECT 1; DELETE FROM sessions WHERE expired = true; DROP TABLE temp_cache;",
            Some("postgres"),
        );
        assert!(res.valid);
        assert!(!res.read_only);
        assert_eq!(res.statements.len(), 3);
        assert_eq!(res.statements[0].kind, "read");
        assert_eq!(res.statements[1].kind, "dml");
        assert_eq!(res.statements[2].kind, "ddl");
    }

    #[test]
    fn fails_closed_on_invalid_sql() {
        let res = analyze_sql("SELECT FROM WHERE ???", Some("postgres"));
        assert!(!res.valid);
        assert!(!res.read_only);
        assert!(res.error.is_some());
    }
}
