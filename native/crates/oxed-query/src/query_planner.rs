//! Multi-dialect SQL statement splitter, safety analyzer, parameter extractor,
//! and bounded pagination rewriter (`oxed-query`).
//!
//! Operates directly on a lexer-aware token stream so it handles PostgreSQL
//! dollar-quoted strings (`$$...$$`, `$tag$...$tag$`), nested `/* ... */`
//! block comments, `--` / `#` line comments, and dialect string/identifier
//! quoting without failing on dialect-specific syntax extensions.

use serde_json::{json, Value};

/// Supported SQL dialects for lexing, classification, and pagination.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SqlDialect {
    #[default]
    Postgres,
    MySql,
    Sqlite,
    Generic,
}

impl SqlDialect {
    /// Parses a dialect string (case-insensitive), defaulting to `Postgres`.
    pub fn from_name(name: Option<&str>) -> Self {
        match name.unwrap_or("postgres").to_ascii_lowercase().as_str() {
            "mysql" | "mariadb" => Self::MySql,
            "sqlite" | "sqlite3" => Self::Sqlite,
            "generic" | "ansi" => Self::Generic,
            _ => Self::Postgres,
        }
    }

    /// Returns the canonical lowercase identifier for this dialect.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Postgres => "postgres",
            Self::MySql => "mysql",
            Self::Sqlite => "sqlite",
            Self::Generic => "generic",
        }
    }
}

/// High-level safety classification of a single SQL statement.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatementClass {
    ReadOnly,
    DmlWrite,
    Ddl,
    TransactionControl,
    Admin,
}

impl StatementClass {
    /// Returns the camelCase wire identifier for this classification.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::ReadOnly => "readOnly",
            Self::DmlWrite => "dmlWrite",
            Self::Ddl => "ddl",
            Self::TransactionControl => "transactionControl",
            Self::Admin => "admin",
        }
    }

    /// Returns `true` only for statements that do not mutate data or schema.
    pub fn is_read_only(&self) -> bool {
        matches!(self, Self::ReadOnly)
    }
}

/// Kind of SQL parameter placeholder discovered during lexing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParameterKind {
    /// PostgreSQL positional parameter (`$1`, `$2`, ...).
    DollarPositional,
    /// Anonymous positional parameter (`?`).
    QuestionMark,
    /// Named parameter (`:name`).
    NamedColon,
}

impl ParameterKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::DollarPositional => "dollarPositional",
            Self::QuestionMark => "questionMark",
            Self::NamedColon => "namedColon",
        }
    }
}

/// A parameter placeholder extracted from a SQL statement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueryParameter {
    pub kind: ParameterKind,
    pub token: String,
    pub name_or_index: String,
    pub byte_offset: usize,
}

impl QueryParameter {
    pub fn to_json(&self) -> Value {
        json!({
            "kind": self.kind.as_str(),
            "token": self.token,
            "nameOrIndex": self.name_or_index,
            "byteOffset": self.byte_offset,
        })
    }
}

/// Severity of a safety finding emitted by the query planner.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SafetySeverity {
    Info,
    Warning,
    Critical,
}

impl SafetySeverity {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Info => "info",
            Self::Warning => "warning",
            Self::Critical => "critical",
        }
    }
}

/// Actionable safety finding for a statement or batch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SafetyFinding {
    pub code: String,
    pub severity: SafetySeverity,
    pub message: String,
    pub statement_index: Option<usize>,
}

impl SafetyFinding {
    pub fn to_json(&self) -> Value {
        json!({
            "code": self.code,
            "severity": self.severity.as_str(),
            "message": self.message,
            "statementIndex": self.statement_index,
        })
    }
}

/// A single SQL statement produced by lexer-aware splitting.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SplitStatement {
    pub index: usize,
    pub sql: String,
    pub start_byte: usize,
    pub end_byte: usize,
    pub start_line: usize,
    pub end_line: usize,
    pub class: StatementClass,
    pub leading_verb: String,
    pub missing_where_clause: bool,
    pub existing_limit: Option<u64>,
    pub existing_offset: Option<u64>,
    pub has_unterminated_token: bool,
    pub parameters: Vec<QueryParameter>,
}

impl SplitStatement {
    pub fn to_json(&self) -> Value {
        json!({
            "index": self.index,
            "sql": self.sql,
            "startByte": self.start_byte,
            "endByte": self.end_byte,
            "startLine": self.start_line,
            "endLine": self.end_line,
            "class": self.class.as_str(),
            "readOnly": self.class.is_read_only(),
            "leadingVerb": self.leading_verb,
            "missingWhereClause": self.missing_where_clause,
            "existingLimit": self.existing_limit,
            "existingOffset": self.existing_offset,
            "hasUnterminatedToken": self.has_unterminated_token,
            "parameters": self.parameters.iter().map(QueryParameter::to_json).collect::<Vec<_>>(),
        })
    }
}

/// Options controlling safety enforcement and pagination rewriting.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueryPlanOptions {
    pub dialect: SqlDialect,
    pub read_only_only: bool,
    pub allow_multi_statement: bool,
    pub require_where_for_mutations: bool,
    pub max_rows: Option<u64>,
    pub offset: Option<u64>,
}

impl Default for QueryPlanOptions {
    fn default() -> Self {
        Self {
            dialect: SqlDialect::Postgres,
            read_only_only: false,
            allow_multi_statement: false,
            require_where_for_mutations: true,
            max_rows: None,
            offset: None,
        }
    }
}

/// Full result of planning and optionally rewriting a SQL submission.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueryPlanResult {
    pub dialect: SqlDialect,
    pub allowed: bool,
    pub read_only: bool,
    pub is_multi_statement: bool,
    pub statement_count: usize,
    pub rewritten: bool,
    pub planned_sql: String,
    pub applied_limit: Option<u64>,
    pub applied_offset: Option<u64>,
    pub statements: Vec<SplitStatement>,
    pub parameters: Vec<QueryParameter>,
    pub findings: Vec<SafetyFinding>,
}

impl QueryPlanResult {
    pub fn to_json(&self) -> Value {
        json!({
            "dialect": self.dialect.as_str(),
            "allowed": self.allowed,
            "readOnly": self.read_only,
            "isMultiStatement": self.is_multi_statement,
            "statementCount": self.statement_count,
            "rewritten": self.rewritten,
            "plannedSql": self.planned_sql,
            "appliedLimit": self.applied_limit,
            "appliedOffset": self.applied_offset,
            "statements": self.statements.iter().map(SplitStatement::to_json).collect::<Vec<_>>(),
            "parameters": self.parameters.iter().map(QueryParameter::to_json).collect::<Vec<_>>(),
            "findings": self.findings.iter().map(SafetyFinding::to_json).collect::<Vec<_>>(),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum TokenKind {
    Word(String),
    Number(String),
    Semicolon,
    LParen,
    RParen,
    Comma,
    Parameter(ParameterKind, String),
    Other,
}

#[derive(Debug, Clone)]
struct LexToken {
    kind: TokenKind,
    start: usize,
    end: usize,
}

#[derive(Debug, Clone)]
struct LexOutput {
    tokens: Vec<LexToken>,
    has_unterminated_token: bool,
}

/// Splits a multi-statement SQL script into lexer-accurate statements with
/// classification, parameter extraction, and safety metadata.
pub fn split_sql_statements(sql: &str, dialect: SqlDialect) -> Vec<SplitStatement> {
    let lex = lex_sql(sql, dialect);
    let mut raw_spans: Vec<(usize, usize, Vec<LexToken>)> = Vec::new();

    let mut stmt_start: Option<usize> = None;
    let mut stmt_end: usize = 0;
    let mut current_tokens: Vec<LexToken> = Vec::new();

    for tok in lex.tokens {
        if tok.kind == TokenKind::Semicolon {
            if let Some(start) = stmt_start.take() {
                raw_spans.push((start, stmt_end, std::mem::take(&mut current_tokens)));
            }
            continue;
        }
        if stmt_start.is_none() {
            stmt_start = Some(tok.start);
        }
        stmt_end = tok.end;
        current_tokens.push(tok);
    }

    if let Some(start) = stmt_start {
        raw_spans.push((start, stmt_end, current_tokens));
    }

    let total = raw_spans.len();
    let mut statements = Vec::with_capacity(total);

    for (index, (start_byte, end_byte, tokens)) in raw_spans.into_iter().enumerate() {
        let slice = sql[start_byte..end_byte].trim();
        if slice.is_empty() {
            continue;
        }
        let start_line = line_number_at(sql, start_byte);
        let end_line = line_number_at(sql, end_byte.saturating_sub(1).max(start_byte));
        let (class, leading_verb) = classify_tokens(&tokens);
        let missing_where_clause =
            is_unbounded_mutation(&tokens, &leading_verb);
        let limit_info = find_top_level_limit_offset(&tokens);
        let parameters = extract_parameters(&tokens, start_byte);
        let has_unterminated = lex.has_unterminated_token && index + 1 == total;

        statements.push(SplitStatement {
            index,
            sql: slice.to_string(),
            start_byte,
            end_byte,
            start_line,
            end_line,
            class,
            leading_verb,
            missing_where_clause,
            existing_limit: limit_info.limit_value,
            existing_offset: limit_info.offset_value,
            has_unterminated_token: has_unterminated,
            parameters,
        });
    }

    statements
}

/// Analyzes SQL against safety policies and optionally rewrites a single safe
/// `SELECT` statement with bounded `LIMIT`/`OFFSET` pagination.
pub fn plan_safe_query(sql: &str, options: &QueryPlanOptions) -> QueryPlanResult {
    let statements = split_sql_statements(sql, options.dialect);
    let statement_count = statements.len();
    let is_multi_statement = statement_count > 1;
    let read_only = !statements.is_empty() && statements.iter().all(|s| s.class.is_read_only());

    let mut findings: Vec<SafetyFinding> = Vec::new();
    let mut allowed = true;

    if statements.is_empty() {
        allowed = false;
        findings.push(SafetyFinding {
            code: "EMPTY_QUERY".to_string(),
            severity: SafetySeverity::Warning,
            message: "No executable SQL statements found.".to_string(),
            statement_index: None,
        });
    }

    if is_multi_statement && !options.allow_multi_statement {
        allowed = false;
        findings.push(SafetyFinding {
            code: "MULTI_STATEMENT_BATCH".to_string(),
            severity: SafetySeverity::Critical,
            message: format!(
                "Batch contains {statement_count} statements, but multi-statement execution is disabled."
            ),
            statement_index: None,
        });
    }

    for stmt in &statements {
        if stmt.has_unterminated_token {
            allowed = false;
            findings.push(SafetyFinding {
                code: "UNTERMINATED_LITERAL_OR_COMMENT".to_string(),
                severity: SafetySeverity::Critical,
                message: "Statement contains an unterminated string literal, quoted identifier, or block comment.".to_string(),
                statement_index: Some(stmt.index),
            });
        }

        if options.read_only_only && !stmt.class.is_read_only() {
            allowed = false;
            findings.push(SafetyFinding {
                code: "NON_READ_ONLY_STATEMENT".to_string(),
                severity: SafetySeverity::Critical,
                message: format!(
                    "Statement {} ({}) is classified as '{}' and blocked in read-only mode.",
                    stmt.index + 1,
                    stmt.leading_verb,
                    stmt.class.as_str()
                ),
                statement_index: Some(stmt.index),
            });
        }

        if stmt.missing_where_clause {
            if options.require_where_for_mutations {
                allowed = false;
            }
            findings.push(SafetyFinding {
                code: "MISSING_WHERE_CLAUSE".to_string(),
                severity: SafetySeverity::Critical,
                message: format!(
                    "{} statement without a top-level WHERE clause would affect all rows.",
                    stmt.leading_verb
                ),
                statement_index: Some(stmt.index),
            });
        }
    }

    let all_parameters: Vec<QueryParameter> = statements
        .iter()
        .flat_map(|s| s.parameters.iter().cloned())
        .collect();

    let mut planned_sql = sql.trim().to_string();
    let mut rewritten = false;
    let mut applied_limit = None;
    let mut applied_offset = None;

    if statement_count == 1
        && statements[0].class == StatementClass::ReadOnly
        && is_paginatable_select(&statements[0].leading_verb)
        && !statements[0].has_unterminated_token
        && (options.max_rows.is_some() || options.offset.is_some())
    {
        let stmt_sql = &statements[0].sql;
        let rewrite = rewrite_select_pagination(
            stmt_sql,
            options.dialect,
            options.max_rows,
            options.offset,
        );
        planned_sql = rewrite.sql;
        rewritten = rewrite.rewritten;
        applied_limit = rewrite.applied_limit;
        applied_offset = rewrite.applied_offset;
    } else if statement_count == 1 {
        applied_limit = statements[0].existing_limit;
        applied_offset = statements[0].existing_offset;
    }

    QueryPlanResult {
        dialect: options.dialect,
        allowed,
        read_only,
        is_multi_statement,
        statement_count,
        rewritten,
        planned_sql,
        applied_limit,
        applied_offset,
        statements,
        parameters: all_parameters,
        findings,
    }
}

fn is_paginatable_select(leading_verb: &str) -> bool {
    matches!(leading_verb, "SELECT" | "VALUES" | "TABLE")
}

struct PaginationRewrite {
    sql: String,
    rewritten: bool,
    applied_limit: Option<u64>,
    applied_offset: Option<u64>,
}

fn rewrite_select_pagination(
    stmt_sql: &str,
    dialect: SqlDialect,
    max_rows: Option<u64>,
    requested_offset: Option<u64>,
) -> PaginationRewrite {
    let lex = lex_sql(stmt_sql, dialect);
    let info = find_top_level_limit_offset(&lex.tokens);

    let mut sql = stmt_sql.to_string();
    let mut rewritten = false;
    let mut applied_limit = info.limit_value;
    let mut applied_offset = info.offset_value;

    // 1. Cap existing numeric LIMIT if it exceeds max_rows.
    if let Some(cap) = max_rows {
        let clamped_cap = cap.clamp(1, 100_000);
        if let Some((start, end, existing)) = info.limit_literal_span {
            if existing > clamped_cap {
                let replacement = clamped_cap.to_string();
                sql.replace_range(start..end, &replacement);
                rewritten = true;
                applied_limit = Some(clamped_cap);
            }
        } else if !info.has_limit_clause {
            // Insert LIMIT before trailing locking clause (FOR UPDATE / FOR SHARE) if present.
            let insert_pos = info.locking_clause_start.unwrap_or(sql.len());
            let leading = if insert_pos > 0 && sql.as_bytes()[insert_pos - 1].is_ascii_whitespace()
            {
                ""
            } else {
                " "
            };
            let mut clause = format!("{leading}LIMIT {clamped_cap}");
            if let Some(off) = requested_offset {
                if !info.has_offset_clause {
                    clause.push_str(&format!(" OFFSET {off}"));
                    applied_offset = Some(off);
                }
            }
            if insert_pos < sql.len() {
                clause.push(' ');
            }
            sql.insert_str(insert_pos, &clause);
            rewritten = true;
            applied_limit = Some(clamped_cap);
            return PaginationRewrite {
                sql,
                rewritten,
                applied_limit,
                applied_offset,
            };
        }
    }

    // 2. Append OFFSET if requested and not already present.
    if let Some(off) = requested_offset {
        if !info.has_offset_clause {
            // Re-lex after potential LIMIT replacement so byte offsets remain exact.
            let updated_lex = lex_sql(&sql, dialect);
            let updated_info = find_top_level_limit_offset(&updated_lex.tokens);
            let insert_pos = updated_info.locking_clause_start.unwrap_or(sql.len());
            let leading = if insert_pos > 0 && sql.as_bytes()[insert_pos - 1].is_ascii_whitespace()
            {
                ""
            } else {
                " "
            };
            let mut clause = format!("{leading}OFFSET {off}");
            if insert_pos < sql.len() {
                clause.push(' ');
            }
            sql.insert_str(insert_pos, &clause);
            rewritten = true;
            applied_offset = Some(off);
        }
    }

    PaginationRewrite {
        sql,
        rewritten,
        applied_limit,
        applied_offset,
    }
}

#[derive(Debug, Default)]
struct LimitOffsetInfo {
    has_limit_clause: bool,
    limit_value: Option<u64>,
    limit_literal_span: Option<(usize, usize, u64)>,
    has_offset_clause: bool,
    offset_value: Option<u64>,
    locking_clause_start: Option<usize>,
}

fn find_top_level_limit_offset(tokens: &[LexToken]) -> LimitOffsetInfo {
    let mut info = LimitOffsetInfo::default();
    let mut depth: usize = 0;

    let mut i = 0;
    while i < tokens.len() {
        match &tokens[i].kind {
            TokenKind::LParen => depth += 1,
            TokenKind::RParen => depth = depth.saturating_sub(1),
            TokenKind::Word(w) if depth == 0 => {
                if w == "LIMIT" {
                    info.has_limit_clause = true;
                    // Handle MySQL `LIMIT offset, count` as well as `LIMIT count`.
                    if let Some(next) = tokens.get(i + 1) {
                        if let TokenKind::Number(n) = &next.kind {
                            if let Ok(first_num) = n.parse::<u64>() {
                                let is_mysql_pair = matches!(
                                    tokens.get(i + 2).map(|t| &t.kind),
                                    Some(TokenKind::Comma)
                                );
                                if is_mysql_pair {
                                    if let Some(third) = tokens.get(i + 3) {
                                        if let TokenKind::Number(count_str) = &third.kind {
                                            if let Ok(count) = count_str.parse::<u64>() {
                                                info.has_offset_clause = true;
                                                info.offset_value = Some(first_num);
                                                info.limit_value = Some(count);
                                                info.limit_literal_span =
                                                    Some((third.start, third.end, count));
                                                i += 4;
                                                continue;
                                            }
                                        }
                                    }
                                }
                                info.limit_value = Some(first_num);
                                info.limit_literal_span = Some((next.start, next.end, first_num));
                            }
                        }
                    }
                } else if w == "OFFSET" {
                    info.has_offset_clause = true;
                    if let Some(next) = tokens.get(i + 1) {
                        if let TokenKind::Number(n) = &next.kind {
                            if let Ok(val) = n.parse::<u64>() {
                                info.offset_value = Some(val);
                            }
                        }
                    }
                } else if w == "FOR" && info.locking_clause_start.is_none() {
                    if let Some(next) = tokens.get(i + 1) {
                        if let TokenKind::Word(lock_word) = &next.kind {
                            if matches!(
                                lock_word.as_str(),
                                "UPDATE" | "SHARE" | "NO" | "KEY"
                            ) {
                                info.locking_clause_start = Some(tokens[i].start);
                            }
                        }
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }

    info
}

fn classify_tokens(tokens: &[LexToken]) -> (StatementClass, String) {
    let Some(first_word) = tokens.iter().find_map(|t| match &t.kind {
        TokenKind::Word(w) => Some(w.as_str()),
        _ => None,
    }) else {
        return (StatementClass::Admin, "UNKNOWN".to_string());
    };

    // For CTEs (`WITH ...`), locate the primary statement verb at paren depth 0.
    let effective_verb = if first_word == "WITH" {
        find_cte_main_verb(tokens).unwrap_or("SELECT")
    } else {
        first_word
    };

    let class = match effective_verb {
        "SELECT" | "VALUES" | "TABLE" | "EXPLAIN" | "SHOW" | "DESCRIBE" | "DESC" => {
            StatementClass::ReadOnly
        }
        "PRAGMA" => {
            // `PRAGMA foo = bar` mutates; `PRAGMA table_info(...)` reads.
            let has_assignment = tokens
                .iter()
                .any(|t| matches!(t.kind, TokenKind::Other));
            if has_assignment {
                StatementClass::Admin
            } else {
                StatementClass::ReadOnly
            }
        }
        "INSERT" | "UPDATE" | "DELETE" | "MERGE" | "REPLACE" | "COPY" | "UPSERT" => {
            StatementClass::DmlWrite
        }
        "CREATE" | "ALTER" | "DROP" | "TRUNCATE" | "RENAME" | "COMMENT" => StatementClass::Ddl,
        "BEGIN" | "START" | "COMMIT" | "END" | "ROLLBACK" | "ABORT" | "SAVEPOINT" | "RELEASE"
        | "PREPARE" => StatementClass::TransactionControl,
        "SET" => {
            let second = tokens
                .iter()
                .filter_map(|t| match &t.kind {
                    TokenKind::Word(w) => Some(w.as_str()),
                    _ => None,
                })
                .nth(1);
            if matches!(second, Some("TRANSACTION")) {
                StatementClass::TransactionControl
            } else {
                StatementClass::Admin
            }
        }
        _ => StatementClass::Admin,
    };

    (class, effective_verb.to_string())
}

fn find_cte_main_verb(tokens: &[LexToken]) -> Option<&'static str> {
    let mut depth: usize = 0;
    let mut saw_cte_body = false;

    for tok in tokens {
        match &tok.kind {
            TokenKind::LParen => {
                depth += 1;
                saw_cte_body = true;
            }
            TokenKind::RParen => {
                depth = depth.saturating_sub(1);
            }
            TokenKind::Word(w) if depth == 0 && saw_cte_body => match w.as_str() {
                "SELECT" => return Some("SELECT"),
                "INSERT" => return Some("INSERT"),
                "UPDATE" => return Some("UPDATE"),
                "DELETE" => return Some("DELETE"),
                "MERGE" => return Some("MERGE"),
                "VALUES" => return Some("VALUES"),
                _ => {}
            },
            _ => {}
        }
    }
    None
}

fn is_unbounded_mutation(tokens: &[LexToken], leading_verb: &str) -> bool {
    if leading_verb != "UPDATE" && leading_verb != "DELETE" {
        return false;
    }

    let mut depth: usize = 0;
    for tok in tokens {
        match &tok.kind {
            TokenKind::LParen => depth += 1,
            TokenKind::RParen => depth = depth.saturating_sub(1),
            TokenKind::Word(w) if depth == 0 && w == "WHERE" => return false,
            _ => {}
        }
    }
    true
}

fn extract_parameters(tokens: &[LexToken], stmt_start_byte: usize) -> Vec<QueryParameter> {
    let mut params = Vec::new();
    let mut qmark_index: usize = 0;

    for tok in tokens {
        if let TokenKind::Parameter(kind, raw) = &tok.kind {
            let name_or_index = match kind {
                ParameterKind::DollarPositional => raw.trim_start_matches('$').to_string(),
                ParameterKind::NamedColon => raw.trim_start_matches(':').to_string(),
                ParameterKind::QuestionMark => {
                    qmark_index += 1;
                    qmark_index.to_string()
                }
            };
            params.push(QueryParameter {
                kind: *kind,
                token: raw.clone(),
                name_or_index,
                byte_offset: tok.start.saturating_sub(stmt_start_byte),
            });
        }
    }

    params
}

fn line_number_at(sql: &str, byte_offset: usize) -> usize {
    let end = byte_offset.min(sql.len());
    sql.as_bytes()[..end]
        .iter()
        .filter(|&&b| b == b'\n')
        .count()
        + 1
}

/// Lexer-aware SQL tokenizer handling:
/// - single-quoted strings (`''` escapes, `E'...'` and MySQL `\'` escapes)
/// - double-quoted identifiers (`""` escapes)
/// - MySQL backtick identifiers (`` `` `` escapes)
/// - PostgreSQL dollar-quoted strings (`$$...$$`, `$tag$...$tag$`)
/// - `--` and MySQL `#` line comments
/// - nested `/* ... */` block comments
/// - parameter placeholders (`$1`, `?`, `:name`) without false positives on `::cast`
fn lex_sql(sql: &str, dialect: SqlDialect) -> LexOutput {
    let bytes = sql.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut tokens = Vec::new();
    let mut has_unterminated_token = false;

    while i < len {
        let b = bytes[i];

        // 1. Whitespace
        if b.is_ascii_whitespace() {
            i += 1;
            continue;
        }

        // 2. Line comment: `-- ...`
        if b == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // 3. MySQL `# ...` line comment
        if dialect == SqlDialect::MySql && b == b'#' {
            i += 1;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // 4. Block comment: `/* ... */` with nesting support
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            let mut depth: usize = 1;
            while i < len && depth > 0 {
                if bytes[i] == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
                    depth += 1;
                    i += 2;
                } else if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            if depth > 0 {
                has_unterminated_token = true;
            }
            continue;
        }

        // 5. PostgreSQL escape string `E'...'` / `e'...'`
        if (b == b'E' || b == b'e') && i + 1 < len && bytes[i + 1] == b'\'' {
            let start = i;
            i += 2;
            let closed = consume_single_quoted(bytes, &mut i, true);
            if !closed {
                has_unterminated_token = true;
            }
            tokens.push(LexToken {
                kind: TokenKind::Other,
                start,
                end: i,
            });
            continue;
        }

        // 6. Single-quoted string literal `'...'`
        if b == b'\'' {
            let start = i;
            i += 1;
            let allow_backslash = dialect == SqlDialect::MySql;
            let closed = consume_single_quoted(bytes, &mut i, allow_backslash);
            if !closed {
                has_unterminated_token = true;
            }
            tokens.push(LexToken {
                kind: TokenKind::Other,
                start,
                end: i,
            });
            continue;
        }

        // 7. Double-quoted identifier `"..."`
        if b == b'"' {
            let start = i;
            i += 1;
            let closed = consume_delimited(bytes, &mut i, b'"');
            if !closed {
                has_unterminated_token = true;
            }
            tokens.push(LexToken {
                kind: TokenKind::Other,
                start,
                end: i,
            });
            continue;
        }

        // 8. Backtick-quoted identifier (MySQL/SQLite)
        if b == b'`' {
            let start = i;
            i += 1;
            let closed = consume_delimited(bytes, &mut i, b'`');
            if !closed {
                has_unterminated_token = true;
            }
            tokens.push(LexToken {
                kind: TokenKind::Other,
                start,
                end: i,
            });
            continue;
        }

        // 9. Dollar-quoted string (`$$...$$`, `$tag$...$tag$`) or `$1` positional param
        if b == b'$' {
            let start = i;
            if let Some(tag_end) = match_dollar_quote_tag(bytes, i) {
                let tag = &bytes[i..=tag_end];
                i = tag_end + 1;
                let mut closed = false;
                while i + tag.len() <= len {
                    if &bytes[i..i + tag.len()] == tag {
                        i += tag.len();
                        closed = true;
                        break;
                    }
                    i += 1;
                }
                if !closed {
                    i = len;
                    has_unterminated_token = true;
                }
                tokens.push(LexToken {
                    kind: TokenKind::Other,
                    start,
                    end: i,
                });
                continue;
            }

            // Positional parameter `$1`, `$2`, ...
            if i + 1 < len && bytes[i + 1].is_ascii_digit() {
                i += 1;
                while i < len && bytes[i].is_ascii_digit() {
                    i += 1;
                }
                tokens.push(LexToken {
                    kind: TokenKind::Parameter(
                        ParameterKind::DollarPositional,
                        sql[start..i].to_string(),
                    ),
                    start,
                    end: i,
                });
                continue;
            }

            i += 1;
            tokens.push(LexToken {
                kind: TokenKind::Other,
                start,
                end: i,
            });
            continue;
        }

        // 10. Positional `?` placeholder
        if b == b'?' {
            let start = i;
            i += 1;
            tokens.push(LexToken {
                kind: TokenKind::Parameter(ParameterKind::QuestionMark, "?".to_string()),
                start,
                end: i,
            });
            continue;
        }

        // 11. Type cast `::` vs named parameter `:name`
        if b == b':' {
            let start = i;
            if i + 1 < len && bytes[i + 1] == b':' {
                i += 2;
                tokens.push(LexToken {
                    kind: TokenKind::Other,
                    start,
                    end: i,
                });
                continue;
            }
            if i + 1 < len && is_ident_start(bytes[i + 1]) {
                i += 2;
                while i < len && is_ident_continue(bytes[i]) {
                    i += 1;
                }
                tokens.push(LexToken {
                    kind: TokenKind::Parameter(
                        ParameterKind::NamedColon,
                        sql[start..i].to_string(),
                    ),
                    start,
                    end: i,
                });
                continue;
            }
            i += 1;
            tokens.push(LexToken {
                kind: TokenKind::Other,
                start,
                end: i,
            });
            continue;
        }

        // 12. Structural punctuation
        match b {
            b';' => {
                tokens.push(LexToken {
                    kind: TokenKind::Semicolon,
                    start: i,
                    end: i + 1,
                });
                i += 1;
                continue;
            }
            b'(' => {
                tokens.push(LexToken {
                    kind: TokenKind::LParen,
                    start: i,
                    end: i + 1,
                });
                i += 1;
                continue;
            }
            b')' => {
                tokens.push(LexToken {
                    kind: TokenKind::RParen,
                    start: i,
                    end: i + 1,
                });
                i += 1;
                continue;
            }
            b',' => {
                tokens.push(LexToken {
                    kind: TokenKind::Comma,
                    start: i,
                    end: i + 1,
                });
                i += 1;
                continue;
            }
            _ => {}
        }

        // 13. Numeric literal
        if b.is_ascii_digit() {
            let start = i;
            while i < len && bytes[i].is_ascii_digit() {
                i += 1;
            }
            tokens.push(LexToken {
                kind: TokenKind::Number(sql[start..i].to_string()),
                start,
                end: i,
            });
            continue;
        }

        // 14. Unquoted identifier / keyword
        if is_ident_start(b) {
            let start = i;
            i += 1;
            while i < len && is_ident_continue(bytes[i]) {
                i += 1;
            }
            tokens.push(LexToken {
                kind: TokenKind::Word(sql[start..i].to_ascii_uppercase()),
                start,
                end: i,
            });
            continue;
        }

        // 15. Any other UTF-8 char/operator
        let start = i;
        let ch_len = sql[i..].chars().next().map(|c| c.len_utf8()).unwrap_or(1);
        i += ch_len;
        tokens.push(LexToken {
            kind: TokenKind::Other,
            start,
            end: i,
        });
    }

    LexOutput {
        tokens,
        has_unterminated_token,
    }
}

fn consume_single_quoted(bytes: &[u8], i: &mut usize, allow_backslash: bool) -> bool {
    let len = bytes.len();
    while *i < len {
        let b = bytes[*i];
        if allow_backslash && b == b'\\' && *i + 1 < len {
            *i += 2;
            continue;
        }
        if b == b'\'' {
            if *i + 1 < len && bytes[*i + 1] == b'\'' {
                *i += 2;
                continue;
            }
            *i += 1;
            return true;
        }
        *i += 1;
    }
    false
}

fn consume_delimited(bytes: &[u8], i: &mut usize, quote: u8) -> bool {
    let len = bytes.len();
    while *i < len {
        if bytes[*i] == quote {
            if *i + 1 < len && bytes[*i + 1] == quote {
                *i += 2;
                continue;
            }
            *i += 1;
            return true;
        }
        *i += 1;
    }
    false
}

/// If `bytes[start..]` begins with a valid PostgreSQL dollar-quote delimiter
/// (`$$` or `$tag$` where `tag` starts with `[A-Za-z_]`), returns the index of
/// the closing `$`.
fn match_dollar_quote_tag(bytes: &[u8], start: usize) -> Option<usize> {
    let len = bytes.len();
    if start + 1 >= len || bytes[start] != b'$' {
        return None;
    }
    if bytes[start + 1] == b'$' {
        return Some(start + 1);
    }
    if !is_ident_start(bytes[start + 1]) {
        return None;
    }
    let mut j = start + 2;
    while j < len && is_ident_continue(bytes[j]) {
        j += 1;
    }
    if j < len && bytes[j] == b'$' {
        Some(j)
    } else {
        None
    }
}

fn is_ident_start(b: u8) -> bool {
    b.is_ascii_alphabetic() || b == b'_'
}

fn is_ident_continue(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_dollar_quoted_functions_and_escaped_strings() {
        let sql = r#"
            CREATE FUNCTION greet() RETURNS text AS $fn$
            BEGIN
                RETURN 'hello; world ''quoted''; -- not a comment';
            END;
            $fn$ LANGUAGE plpgsql;
            SELECT $$a;b;c$$ AS literal, "col;name" FROM demo;
        "#;

        let stmts = split_sql_statements(sql, SqlDialect::Postgres);
        assert_eq!(stmts.len(), 2);
        assert_eq!(stmts[0].class, StatementClass::Ddl);
        assert_eq!(stmts[0].leading_verb, "CREATE");
        assert!(stmts[0].sql.contains("$fn$"));
        assert_eq!(stmts[1].class, StatementClass::ReadOnly);
        assert_eq!(stmts[1].leading_verb, "SELECT");
        assert!(stmts[1].sql.contains("$$a;b;c$$"));
    }

    #[test]
    fn handles_nested_block_comments_and_line_comments() {
        let sql = r#"
            /* outer comment
               /* nested ; comment with 'unclosed quote */
               still commented; DELETE FROM users;
            */
            -- trailing line comment ;
            SELECT 1; /* inline comment */ SELECT 2;
        "#;

        let stmts = split_sql_statements(sql, SqlDialect::Postgres);
        assert_eq!(stmts.len(), 2);
        assert_eq!(stmts[0].sql, "SELECT 1");
        assert_eq!(stmts[1].sql, "SELECT 2");
        assert!(!stmts[0].has_unterminated_token);
        assert!(!stmts[1].has_unterminated_token);
    }

    #[test]
    fn detects_unsafe_update_and_delete_without_top_level_where() {
        let sql = "UPDATE users SET role = (SELECT r FROM roles WHERE id = 1)";
        let plan = plan_safe_query(sql, &QueryPlanOptions::default());
        assert!(!plan.allowed);
        assert!(!plan.read_only);
        assert!(plan.statements[0].missing_where_clause);
        assert!(plan
            .findings
            .iter()
            .any(|f| f.code == "MISSING_WHERE_CLAUSE"));

        let safe_delete = "DELETE FROM sessions WHERE expired_at < now()";
        let safe_plan = plan_safe_query(safe_delete, &QueryPlanOptions::default());
        assert!(safe_plan.allowed);
        assert!(!safe_plan.statements[0].missing_where_clause);
    }

    #[test]
    fn classifies_cte_mutation_and_flags_missing_where() {
        let sql = "WITH doomed AS (SELECT id FROM logs WHERE old = true) DELETE FROM logs";
        let plan = plan_safe_query(sql, &QueryPlanOptions::default());
        assert!(!plan.allowed);
        assert_eq!(plan.statements[0].class, StatementClass::DmlWrite);
        assert_eq!(plan.statements[0].leading_verb, "DELETE");
        assert!(plan.statements[0].missing_where_clause);
    }

    #[test]
    fn extracts_parameters_and_ignores_casts_and_literals() {
        let sql = "SELECT id::text, '$1 :fake ?' FROM orders WHERE tenant_id = $1 AND status = :status AND total > ? AND kind = $2::int";
        let stmts = split_sql_statements(sql, SqlDialect::Postgres);
        assert_eq!(stmts.len(), 1);
        let params = &stmts[0].parameters;
        assert_eq!(params.len(), 4);
        assert_eq!(params[0].kind, ParameterKind::DollarPositional);
        assert_eq!(params[0].name_or_index, "1");
        assert_eq!(params[1].kind, ParameterKind::NamedColon);
        assert_eq!(params[1].name_or_index, "status");
        assert_eq!(params[2].kind, ParameterKind::QuestionMark);
        assert_eq!(params[2].name_or_index, "1");
        assert_eq!(params[3].kind, ParameterKind::DollarPositional);
        assert_eq!(params[3].name_or_index, "2");
    }

    #[test]
    fn rewrites_select_pagination_and_caps_oversized_limits() {
        let opts = QueryPlanOptions {
            dialect: SqlDialect::Postgres,
            read_only_only: true,
            max_rows: Some(100),
            offset: Some(20),
            ..Default::default()
        };

        // 1. Injects LIMIT + OFFSET when absent
        let res1 = plan_safe_query("SELECT * FROM events ORDER BY id DESC;", &opts);
        assert!(res1.allowed);
        assert!(res1.rewritten);
        assert_eq!(res1.applied_limit, Some(100));
        assert_eq!(res1.applied_offset, Some(20));
        assert_eq!(
            res1.planned_sql,
            "SELECT * FROM events ORDER BY id DESC LIMIT 100 OFFSET 20"
        );

        // 2. Caps existing oversized LIMIT
        let res2 = plan_safe_query("SELECT * FROM events LIMIT 5000", &opts);
        assert!(res2.rewritten);
        assert_eq!(res2.applied_limit, Some(100));
        assert_eq!(res2.applied_offset, Some(20));
        assert_eq!(res2.planned_sql, "SELECT * FROM events LIMIT 100 OFFSET 20");

        // 3. Preserves existing smaller LIMIT and explicit OFFSET
        let res3 = plan_safe_query("SELECT * FROM events LIMIT 25 OFFSET 5", &opts);
        assert!(!res3.rewritten);
        assert_eq!(res3.applied_limit, Some(25));
        assert_eq!(res3.applied_offset, Some(5));

        // 4. Inserts LIMIT before FOR UPDATE
        let res4 = plan_safe_query("SELECT * FROM jobs FOR UPDATE", &opts);
        assert!(res4.rewritten);
        assert_eq!(
            res4.planned_sql,
            "SELECT * FROM jobs LIMIT 100 OFFSET 20 FOR UPDATE"
        );
    }

    #[test]
    fn blocks_multi_statement_batches_and_serializes_camel_case_json() {
        let opts = QueryPlanOptions {
            read_only_only: true,
            allow_multi_statement: false,
            ..Default::default()
        };
        let plan = plan_safe_query("SELECT 1; BEGIN; DROP TABLE audit;", &opts);
        assert!(!plan.allowed);
        assert!(plan.is_multi_statement);
        assert_eq!(plan.statement_count, 3);
        assert_eq!(plan.statements[1].class, StatementClass::TransactionControl);
        assert_eq!(plan.statements[2].class, StatementClass::Ddl);

        let json = plan.to_json();
        assert_eq!(json["isMultiStatement"], true);
        assert_eq!(json["statementCount"], 3);
        assert_eq!(json["statements"][1]["class"], "transactionControl");
    }

    #[test]
    fn flags_unterminated_comment_as_critical() {
        let plan = plan_safe_query("SELECT 1 /* unclosed", &QueryPlanOptions::default());
        assert!(!plan.allowed);
        assert!(plan
            .findings
            .iter()
            .any(|f| f.code == "UNTERMINATED_LITERAL_OR_COMMENT"));
    }
}
