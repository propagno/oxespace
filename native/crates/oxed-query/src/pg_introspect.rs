//! Safe PostgreSQL catalog introspection SQL builders preventing SQL injection (Wave G2).

/// Safely quotes a PostgreSQL identifier (`"ident"`), doubling embedded `"` characters.
/// Rejects empty identifiers and NUL bytes.
pub fn quote_pg_ident(ident: &str) -> Result<String, String> {
    if ident.is_empty() {
        return Err("PostgreSQL identifier must not be empty".to_string());
    }
    if ident.as_bytes().contains(&0) {
        return Err("PostgreSQL identifier must not contain NUL bytes".to_string());
    }
    Ok(format!("\"{}\"", ident.replace('"', "\"\"")))
}

/// Safely quotes a PostgreSQL string literal (`'value'`), doubling embedded `'` characters.
/// Rejects empty values (when required by callers) and NUL bytes.
fn quote_pg_literal(value: &str, label: &str) -> Result<String, String> {
    if value.is_empty() {
        return Err(format!("PostgreSQL {label} must not be empty"));
    }
    if value.as_bytes().contains(&0) {
        return Err(format!("PostgreSQL {label} must not contain NUL bytes"));
    }
    Ok(format!("'{}'", value.replace('\'', "''")))
}

/// Builds a safe read-only SQL query listing non-system schemas in a PostgreSQL database.
pub fn list_schemas_sql() -> String {
    "SELECT schema_name \
     FROM information_schema.schemata \
     WHERE schema_name NOT IN ('pg_catalog', 'information_schema', 'pg_toast') \
       AND schema_name NOT LIKE 'pg_temp_%' \
       AND schema_name NOT LIKE 'pg_toast_temp_%' \
     ORDER BY schema_name ASC"
        .to_string()
}

/// Builds a safe read-only SQL query listing tables and views within `schema`.
pub fn list_tables_sql(schema: &str) -> Result<String, String> {
    let quoted_schema = quote_pg_literal(schema, "schema")?;
    Ok(format!(
        "SELECT table_name, table_type \
         FROM information_schema.tables \
         WHERE table_schema = {quoted_schema} \
         ORDER BY table_name ASC"
    ))
}

/// Builds a safe read-only SQL query listing columns and types for `schema`.`table`.
pub fn list_columns_sql(schema: &str, table: &str) -> Result<String, String> {
    let quoted_schema = quote_pg_literal(schema, "schema")?;
    let quoted_table = quote_pg_literal(table, "table")?;
    Ok(format!(
        "SELECT column_name, data_type, is_nullable, column_default, ordinal_position \
         FROM information_schema.columns \
         WHERE table_schema = {quoted_schema} AND table_name = {quoted_table} \
         ORDER BY ordinal_position ASC"
    ))
}

/// Builds a safe read-only SQL query listing indexes for `schema`.`table`.
pub fn list_indexes_sql(schema: &str, table: &str) -> Result<String, String> {
    let quoted_schema = quote_pg_literal(schema, "schema")?;
    let quoted_table = quote_pg_literal(table, "table")?;
    Ok(format!(
        "SELECT indexname, indexdef \
         FROM pg_catalog.pg_indexes \
         WHERE schemaname = {quoted_schema} AND tablename = {quoted_table} \
         ORDER BY indexname ASC"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use sqlparser::ast::Statement;
    use sqlparser::dialect::PostgreSqlDialect;
    use sqlparser::parser::Parser;

    fn assert_single_select(sql: &str) {
        let stmts = Parser::parse_sql(&PostgreSqlDialect {}, sql).expect("valid PostgreSQL SQL");
        assert_eq!(stmts.len(), 1, "expected exactly 1 SQL statement, got: {sql}");
        assert!(
            matches!(stmts[0], Statement::Query(_)),
            "expected read-only SELECT query, got: {:?}",
            stmts[0]
        );
    }

    #[test]
    fn quote_pg_ident_escapes_double_quotes_and_rejects_invalid() {
        assert_eq!(quote_pg_ident("users").unwrap(), "\"users\"");
        assert_eq!(quote_pg_ident("my\"table").unwrap(), "\"my\"\"table\"");
        assert_eq!(
            quote_pg_ident("users\"; DROP TABLE users; --").unwrap(),
            "\"users\"\"; DROP TABLE users; --\""
        );
        assert!(quote_pg_ident("").is_err());
        assert!(quote_pg_ident("bad\0ident").is_err());
    }

    #[test]
    fn list_schemas_sql_is_valid_single_select() {
        let sql = list_schemas_sql();
        assert_single_select(&sql);
        assert!(sql.contains("information_schema.schemata"));
    }

    #[test]
    fn introspection_builders_prevent_sql_injection() {
        let hostile_schema = "public'; DROP TABLE users; --";
        let hostile_table = "orders' UNION SELECT * FROM pg_shadow --";

        let tables_sql = list_tables_sql(hostile_schema).expect("list_tables_sql");
        assert_single_select(&tables_sql);
        assert!(tables_sql.contains("'public''; DROP TABLE users; --'"));

        let cols_sql = list_columns_sql(hostile_schema, hostile_table).expect("list_columns_sql");
        assert_single_select(&cols_sql);
        assert!(cols_sql.contains("'orders'' UNION SELECT * FROM pg_shadow --'"));

        let idx_sql = list_indexes_sql(hostile_schema, hostile_table).expect("list_indexes_sql");
        assert_single_select(&idx_sql);
        assert!(idx_sql.contains("pg_catalog.pg_indexes"));
    }

    #[test]
    fn introspection_builders_reject_empty_or_nul_inputs() {
        assert!(list_tables_sql("").is_err());
        assert!(list_tables_sql("pub\0lic").is_err());
        assert!(list_columns_sql("public", "").is_err());
        assert!(list_columns_sql("", "users").is_err());
        assert!(list_indexes_sql("public", "users\0").is_err());
    }
}
