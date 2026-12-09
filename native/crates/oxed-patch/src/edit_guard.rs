//! Pre-commit syntax and invariant validator for edited files (`oxed-patch`).
//!
//! [`validate_edited_file`] inspects file content before committing a patch or refactor and
//! checks:
//! - Trailing and embedded NUL (`\0`) bytes.
//! - Leftover Git conflict markers (`<<<<<<<`, `|||||||`, `=======`, `>>>>>>>`).
//! - Mixed CRLF (`\r\n`) and LF (`\n`) line-ending anomalies.
//! - Strict RFC 8259 JSON syntax for `.json` files.
//! - Balanced delimiters (`()`, `[]`, `{}`) while respecting language-appropriate comments
//!   and string/char literals.

/// Severity level of an issue detected by [`validate_edited_file`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum EditSeverity {
    /// Advisory issue (does not mark the report invalid).
    Warning,
    /// Blocking syntax or integrity error (marks `report.valid == false`).
    Error,
}

/// A single syntax or invariant issue discovered in an edited file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditIssue {
    /// Severity of the issue.
    pub severity: EditSeverity,
    /// Stable machine-readable issue code (e.g. `unbalanced_delimiter`, `conflict_marker`,
    /// `invalid_json`, `mixed_line_endings`, `trailing_nul_byte`, `nul_byte`).
    pub code: String,
    /// Human-readable description of the issue.
    pub message: String,
    /// Optional 1-based line number where the issue was detected.
    pub line: Option<usize>,
    /// Optional 1-based column number (in Unicode scalar values) where the issue was detected.
    pub column: Option<usize>,
}

/// Validation report returned by [`validate_edited_file`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EditValidationReport {
    /// File path that was validated.
    pub path: String,
    /// `true` when zero `EditSeverity::Error` issues were found.
    pub valid: bool,
    /// All detected errors and warnings in deterministic order.
    pub issues: Vec<EditIssue>,
}

impl EditValidationReport {
    /// Returns the number of `EditSeverity::Error` issues in this report.
    pub fn error_count(&self) -> usize {
        self.issues
            .iter()
            .filter(|i| i.severity == EditSeverity::Error)
            .count()
    }

    /// Returns the number of `EditSeverity::Warning` issues in this report.
    pub fn warning_count(&self) -> usize {
        self.issues
            .iter()
            .filter(|i| i.severity == EditSeverity::Warning)
            .count()
    }
}

/// Validates an edited file's syntax and structural invariants before committing.
pub fn validate_edited_file(path: &str, content: &str) -> EditValidationReport {
    let mut issues = Vec::new();

    check_nul_bytes(content, &mut issues);
    check_conflict_markers(content, &mut issues);
    check_mixed_line_endings(content, &mut issues);

    let ext = file_extension_lower(path);
    if ext.as_deref() == Some("json") {
        check_json_syntax(content, &mut issues);
    } else if should_check_delimiters(ext.as_deref()) {
        let style = LexerStyle::for_path(path, ext.as_deref());
        check_balanced_delimiters(content, style, &mut issues);
    }

    let valid = !issues.iter().any(|i| i.severity == EditSeverity::Error);
    EditValidationReport {
        path: path.to_string(),
        valid,
        issues,
    }
}

fn file_extension_lower(path: &str) -> Option<String> {
    let file_name = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let dot = file_name.rfind('.')?;
    if dot == 0 || dot + 1 >= file_name.len() {
        return None;
    }
    Some(file_name[dot + 1..].to_ascii_lowercase())
}

fn should_check_delimiters(ext: Option<&str>) -> bool {
    !matches!(
        ext,
        Some(
            "md" | "markdown"
                | "txt"
                | "rst"
                | "adoc"
                | "csv"
                | "tsv"
                | "log"
                | "svg"
                | "html"
                | "htm"
                | "xml"
        )
    )
}

fn line_col_at_byte(content: &str, byte_offset: usize) -> (usize, usize) {
    let mut line = 1usize;
    let mut col = 1usize;
    for (idx, ch) in content.char_indices() {
        if idx >= byte_offset {
            break;
        }
        if ch == '\n' {
            line += 1;
            col = 1;
        } else {
            col += 1;
        }
    }
    (line, col)
}

fn check_nul_bytes(content: &str, issues: &mut Vec<EditIssue>) {
    let trimmed = content.trim_end_matches('\0');
    let trailing_nuls = content.len() - trimmed.len();
    if trailing_nuls > 0 {
        let (line, col) = line_col_at_byte(content, trimmed.len());
        issues.push(EditIssue {
            severity: EditSeverity::Error,
            code: "trailing_nul_byte".to_string(),
            message: format!("File ends with {trailing_nuls} trailing NUL byte(s)"),
            line: Some(line),
            column: Some(col),
        });
    }

    if let Some(first_embedded) = trimmed.find('\0') {
        let embedded_count = trimmed.bytes().filter(|&b| b == 0).count();
        let (line, col) = line_col_at_byte(content, first_embedded);
        issues.push(EditIssue {
            severity: EditSeverity::Error,
            code: "nul_byte".to_string(),
            message: format!("File contains {embedded_count} embedded NUL byte(s)"),
            line: Some(line),
            column: Some(col),
        });
    }
}

fn check_conflict_markers(content: &str, issues: &mut Vec<EditIssue>) {
    for (idx, raw_line) in content.split('\n').enumerate() {
        let line = raw_line.strip_suffix('\r').unwrap_or(raw_line);
        let marker = if line == "<<<<<<<" || line.starts_with("<<<<<<< ") {
            Some("<<<<<<<")
        } else if line == "|||||||" || line.starts_with("||||||| ") {
            Some("|||||||")
        } else if line == "=======" {
            Some("=======")
        } else if line == ">>>>>>>" || line.starts_with(">>>>>>> ") {
            Some(">>>>>>>")
        } else {
            None
        };

        if let Some(m) = marker {
            issues.push(EditIssue {
                severity: EditSeverity::Error,
                code: "conflict_marker".to_string(),
                message: format!("Leftover Git conflict marker '{m}'"),
                line: Some(idx + 1),
                column: Some(1),
            });
        }
    }
}

fn check_mixed_line_endings(content: &str, issues: &mut Vec<EditIssue>) {
    let bytes = content.as_bytes();
    let mut crlf_count = 0usize;
    let mut lf_count = 0usize;
    let mut first_crlf_line = None;
    let mut first_lf_line = None;
    let mut line = 1usize;

    for (i, &b) in bytes.iter().enumerate() {
        if b == b'\n' {
            if i > 0 && bytes[i - 1] == b'\r' {
                crlf_count += 1;
                if first_crlf_line.is_none() {
                    first_crlf_line = Some(line);
                }
            } else {
                lf_count += 1;
                if first_lf_line.is_none() {
                    first_lf_line = Some(line);
                }
            }
            line += 1;
        }
    }

    if crlf_count > 0 && lf_count > 0 {
        let transition_line = first_crlf_line
            .unwrap_or(1)
            .max(first_lf_line.unwrap_or(1));
        issues.push(EditIssue {
            severity: EditSeverity::Warning,
            code: "mixed_line_endings".to_string(),
            message: format!(
                "Mixed line endings detected ({crlf_count} CRLF and {lf_count} LF lines)"
            ),
            line: Some(transition_line),
            column: Some(1),
        });
    }
}

#[derive(Debug, Clone, Copy)]
struct LexerStyle {
    c_style_comments: bool,
    nested_block_comments: bool,
    hash_comments: bool,
    dash_comments: bool,
    backtick_strings: bool,
    rust_syntax: bool,
    python_triple_quotes: bool,
}

impl LexerStyle {
    fn for_path(path: &str, ext: Option<&str>) -> Self {
        let file_name = path.rsplit(['/', '\\']).next().unwrap_or(path);
        let lower_name = file_name.to_ascii_lowercase();

        if matches!(ext, Some("rs")) {
            return Self {
                c_style_comments: true,
                nested_block_comments: true,
                hash_comments: false,
                dash_comments: false,
                backtick_strings: false,
                rust_syntax: true,
                python_triple_quotes: false,
            };
        }

        if matches!(ext, Some("py" | "pyi")) {
            return Self {
                c_style_comments: false,
                nested_block_comments: false,
                hash_comments: true,
                dash_comments: false,
                backtick_strings: false,
                rust_syntax: false,
                python_triple_quotes: true,
            };
        }

        if matches!(
            ext,
            Some("sh" | "bash" | "zsh" | "rb" | "yml" | "yaml" | "toml" | "ps1" | "r" | "pl" | "mk")
        ) || lower_name == "makefile"
            || lower_name == "dockerfile"
        {
            return Self {
                c_style_comments: false,
                nested_block_comments: false,
                hash_comments: true,
                dash_comments: false,
                backtick_strings: true,
                rust_syntax: false,
                python_triple_quotes: false,
            };
        }

        if matches!(ext, Some("sql" | "lua" | "hs")) {
            return Self {
                c_style_comments: false,
                nested_block_comments: false,
                hash_comments: false,
                dash_comments: true,
                backtick_strings: false,
                rust_syntax: false,
                python_triple_quotes: false,
            };
        }

        // Default C/JS/TS/Go/Java/CSS-family style.
        Self {
            c_style_comments: true,
            nested_block_comments: false,
            hash_comments: false,
            dash_comments: false,
            backtick_strings: true,
            rust_syntax: false,
            python_triple_quotes: false,
        }
    }
}

fn check_balanced_delimiters(content: &str, style: LexerStyle, issues: &mut Vec<EditIssue>) {
    let bytes = content.as_bytes();
    let len = bytes.len();
    let mut stack: Vec<(char, usize, usize)> = Vec::new();
    let mut i = 0usize;
    let mut line = 1usize;
    let mut col = 1usize;
    let mut prev_was_ident = false;

    while i < len {
        let b = bytes[i];

        // Line comment: `//`
        if style.c_style_comments && b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
            i += 2;
            col += 2;
            while i < len && bytes[i] != b'\n' {
                let ch = content[i..].chars().next().unwrap();
                i += ch.len_utf8();
                col += 1;
            }
            prev_was_ident = false;
            continue;
        }

        // Block comment: `/* ... */` (optionally nested for Rust)
        if style.c_style_comments && b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            col += 2;
            let mut depth = 1usize;
            while i < len && depth > 0 {
                if style.nested_block_comments
                    && bytes[i] == b'/'
                    && i + 1 < len
                    && bytes[i + 1] == b'*'
                {
                    depth += 1;
                    i += 2;
                    col += 2;
                } else if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                    col += 2;
                } else if bytes[i] == b'\n' {
                    line += 1;
                    col = 1;
                    i += 1;
                } else {
                    let ch = content[i..].chars().next().unwrap();
                    i += ch.len_utf8();
                    col += 1;
                }
            }
            prev_was_ident = false;
            continue;
        }

        // Hash line comment: `#`
        if style.hash_comments && b == b'#' {
            i += 1;
            col += 1;
            while i < len && bytes[i] != b'\n' {
                let ch = content[i..].chars().next().unwrap();
                i += ch.len_utf8();
                col += 1;
            }
            prev_was_ident = false;
            continue;
        }

        // Dash line comment: `--`
        if style.dash_comments && b == b'-' && i + 1 < len && bytes[i + 1] == b'-' {
            i += 2;
            col += 2;
            while i < len && bytes[i] != b'\n' {
                let ch = content[i..].chars().next().unwrap();
                i += ch.len_utf8();
                col += 1;
            }
            prev_was_ident = false;
            continue;
        }

        // Rust raw string literal: `r"..."` or `r#"..."#`
        if style.rust_syntax && !prev_was_ident && b == b'r' {
            if let Some((next_i, next_line, next_col)) =
                try_consume_rust_raw_string(content, i, line, col)
            {
                i = next_i;
                line = next_line;
                col = next_col;
                prev_was_ident = false;
                continue;
            }
        }

        // Python triple-quoted strings: `"""..."""` or `'''...'''`
        if style.python_triple_quotes
            && (b == b'"' || b == b'\'')
            && i + 2 < len
            && bytes[i + 1] == b
            && bytes[i + 2] == b
        {
            let quote = b;
            i += 3;
            col += 3;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 1;
                    col += 1;
                    if bytes[i] == b'\n' {
                        line += 1;
                        col = 1;
                        i += 1;
                    } else {
                        let ch = content[i..].chars().next().unwrap();
                        i += ch.len_utf8();
                        col += 1;
                    }
                    continue;
                }
                if bytes[i] == quote
                    && i + 2 < len
                    && bytes[i + 1] == quote
                    && bytes[i + 2] == quote
                {
                    i += 3;
                    col += 3;
                    break;
                }
                if bytes[i] == b'\n' {
                    line += 1;
                    col = 1;
                    i += 1;
                } else {
                    let ch = content[i..].chars().next().unwrap();
                    i += ch.len_utf8();
                    col += 1;
                }
            }
            prev_was_ident = false;
            continue;
        }

        // Double-quoted string literal
        if b == b'"' {
            i += 1;
            col += 1;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 1;
                    col += 1;
                    if bytes[i] == b'\n' {
                        line += 1;
                        col = 1;
                        i += 1;
                    } else {
                        let ch = content[i..].chars().next().unwrap();
                        i += ch.len_utf8();
                        col += 1;
                    }
                    continue;
                }
                if bytes[i] == b'"' {
                    i += 1;
                    col += 1;
                    break;
                }
                if bytes[i] == b'\n' {
                    line += 1;
                    col = 1;
                    i += 1;
                    if !style.rust_syntax {
                        break;
                    }
                } else {
                    let ch = content[i..].chars().next().unwrap();
                    i += ch.len_utf8();
                    col += 1;
                }
            }
            prev_was_ident = false;
            continue;
        }

        // Single-quoted string literal or Rust char literal / lifetime
        if b == b'\'' {
            if style.rust_syntax {
                if let Some((next_i, next_col)) = try_consume_rust_char_literal(content, i, col) {
                    i = next_i;
                    col = next_col;
                    prev_was_ident = false;
                    continue;
                }
                // Otherwise it's a Rust lifetime (e.g. `'a`, `'static`), just advance past `'`.
                i += 1;
                col += 1;
                prev_was_ident = false;
                continue;
            }

            i += 1;
            col += 1;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 1;
                    col += 1;
                    if bytes[i] == b'\n' {
                        line += 1;
                        col = 1;
                        i += 1;
                    } else {
                        let ch = content[i..].chars().next().unwrap();
                        i += ch.len_utf8();
                        col += 1;
                    }
                    continue;
                }
                if bytes[i] == b'\'' {
                    i += 1;
                    col += 1;
                    break;
                }
                if bytes[i] == b'\n' {
                    line += 1;
                    col = 1;
                    i += 1;
                    break;
                }
                let ch = content[i..].chars().next().unwrap();
                i += ch.len_utf8();
                col += 1;
            }
            prev_was_ident = false;
            continue;
        }

        // Backtick template/raw string literal
        if style.backtick_strings && b == b'`' {
            i += 1;
            col += 1;
            while i < len {
                if bytes[i] == b'\\' && i + 1 < len {
                    i += 1;
                    col += 1;
                    if bytes[i] == b'\n' {
                        line += 1;
                        col = 1;
                        i += 1;
                    } else {
                        let ch = content[i..].chars().next().unwrap();
                        i += ch.len_utf8();
                        col += 1;
                    }
                    continue;
                }
                if bytes[i] == b'`' {
                    i += 1;
                    col += 1;
                    break;
                }
                if bytes[i] == b'\n' {
                    line += 1;
                    col = 1;
                    i += 1;
                } else {
                    let ch = content[i..].chars().next().unwrap();
                    i += ch.len_utf8();
                    col += 1;
                }
            }
            prev_was_ident = false;
            continue;
        }

        // Delimiters
        match b {
            b'(' | b'[' | b'{' => {
                stack.push((b as char, line, col));
                i += 1;
                col += 1;
                prev_was_ident = false;
            }
            b')' | b']' | b'}' => {
                let close_ch = b as char;
                match stack.pop() {
                    None => {
                        issues.push(EditIssue {
                            severity: EditSeverity::Error,
                            code: "unbalanced_delimiter".to_string(),
                            message: format!(
                                "Unexpected closing delimiter '{close_ch}' with no matching opener"
                            ),
                            line: Some(line),
                            column: Some(col),
                        });
                    }
                    Some((open_ch, open_line, _open_col)) => {
                        let expected = matching_close(open_ch);
                        if close_ch != expected {
                            issues.push(EditIssue {
                                severity: EditSeverity::Error,
                                code: "unbalanced_delimiter".to_string(),
                                message: format!(
                                    "Mismatched delimiter: expected '{expected}' to close '{open_ch}' from line {open_line}, found '{close_ch}'"
                                ),
                                line: Some(line),
                                column: Some(col),
                            });
                        }
                    }
                }
                i += 1;
                col += 1;
                prev_was_ident = false;
            }
            b'\n' => {
                line += 1;
                col = 1;
                i += 1;
                prev_was_ident = false;
            }
            _ => {
                let ch = content[i..].chars().next().unwrap();
                prev_was_ident = ch.is_alphanumeric() || ch == '_';
                i += ch.len_utf8();
                col += 1;
            }
        }
    }

    for (open_ch, open_line, open_col) in stack {
        issues.push(EditIssue {
            severity: EditSeverity::Error,
            code: "unbalanced_delimiter".to_string(),
            message: format!("Unclosed delimiter '{open_ch}'"),
            line: Some(open_line),
            column: Some(open_col),
        });
    }
}

fn matching_close(open: char) -> char {
    match open {
        '(' => ')',
        '[' => ']',
        '{' => '}',
        _ => open,
    }
}

fn try_consume_rust_char_literal(content: &str, start: usize, start_col: usize) -> Option<(usize, usize)> {
    let bytes = content.as_bytes();
    let len = bytes.len();
    if start + 2 >= len {
        return None;
    }

    let mut i = start + 1;
    let mut col = start_col + 1;

    if bytes[i] == b'\\' {
        // Escaped char literal: `'\n'`, `'\''`, `'\x7f'`, `'\u{1F600}'`
        i += 1;
        col += 1;
        while i < len && bytes[i] != b'\'' && bytes[i] != b'\n' {
            let ch = content[i..].chars().next()?;
            i += ch.len_utf8();
            col += 1;
            if col - start_col > 12 {
                return None;
            }
        }
        if i < len && bytes[i] == b'\'' {
            return Some((i + 1, col + 1));
        }
        return None;
    }

    let ch = content[i..].chars().next()?;
    if ch == '\n' || ch == '\'' {
        return None;
    }
    i += ch.len_utf8();
    col += 1;
    if i < len && bytes[i] == b'\'' {
        Some((i + 1, col + 1))
    } else {
        None
    }
}

fn try_consume_rust_raw_string(
    content: &str,
    start: usize,
    start_line: usize,
    start_col: usize,
) -> Option<(usize, usize, usize)> {
    let bytes = content.as_bytes();
    let len = bytes.len();
    let mut i = start + 1;
    let mut col = start_col + 1;
    let mut hashes = 0usize;

    while i < len && bytes[i] == b'#' {
        hashes += 1;
        i += 1;
        col += 1;
    }
    if i >= len || bytes[i] != b'"' {
        return None;
    }

    i += 1;
    col += 1;
    let mut line = start_line;

    while i < len {
        if bytes[i] == b'"' {
            let mut matched = 0usize;
            while matched < hashes && i + 1 + matched < len && bytes[i + 1 + matched] == b'#' {
                matched += 1;
            }
            if matched == hashes {
                i += 1 + hashes;
                col += 1 + hashes;
                return Some((i, line, col));
            }
        }
        if bytes[i] == b'\n' {
            line += 1;
            col = 1;
            i += 1;
        } else {
            let ch = content[i..].chars().next().unwrap();
            i += ch.len_utf8();
            col += 1;
        }
    }

    Some((i, line, col))
}

// ---------------------------------------------------------------------------
// Strict RFC 8259 JSON syntax validator (zero external dependencies)
// ---------------------------------------------------------------------------

const MAX_JSON_DEPTH: usize = 256;

fn check_json_syntax(content: &str, issues: &mut Vec<EditIssue>) {
    let mut parser = JsonParser::new(content);
    if let Err(err) = parser.parse_document() {
        issues.push(EditIssue {
            severity: EditSeverity::Error,
            code: "invalid_json".to_string(),
            message: err.message,
            line: Some(err.line),
            column: Some(err.column),
        });
    }
}

struct JsonParseError {
    message: String,
    line: usize,
    column: usize,
}

struct JsonParser<'a> {
    src: &'a str,
    bytes: &'a [u8],
    pos: usize,
    line: usize,
    col: usize,
}

impl<'a> JsonParser<'a> {
    fn new(src: &'a str) -> Self {
        Self {
            src,
            bytes: src.as_bytes(),
            pos: 0,
            line: 1,
            col: 1,
        }
    }

    fn err(&self, message: impl Into<String>) -> JsonParseError {
        JsonParseError {
            message: message.into(),
            line: self.line,
            column: self.col,
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn advance_ascii(&mut self) {
        if let Some(b) = self.peek() {
            self.pos += 1;
            if b == b'\n' {
                self.line += 1;
                self.col = 1;
            } else {
                self.col += 1;
            }
        }
    }

    fn skip_ws(&mut self) {
        while let Some(b) = self.peek() {
            if matches!(b, b' ' | b'\t' | b'\n' | b'\r') {
                self.advance_ascii();
            } else {
                break;
            }
        }
    }

    fn parse_document(&mut self) -> Result<(), JsonParseError> {
        self.skip_ws();
        if self.peek().is_none() {
            return Err(self.err("Empty JSON document"));
        }
        self.parse_value(0)?;
        self.skip_ws();
        if let Some(b) = self.peek() {
            return Err(self.err(format!(
                "Unexpected trailing character '{}' after JSON root value",
                b as char
            )));
        }
        Ok(())
    }

    fn parse_value(&mut self, depth: usize) -> Result<(), JsonParseError> {
        if depth > MAX_JSON_DEPTH {
            return Err(self.err("JSON nesting depth exceeds maximum allowed limit"));
        }
        self.skip_ws();
        match self.peek() {
            Some(b'{') => self.parse_object(depth + 1),
            Some(b'[') => self.parse_array(depth + 1),
            Some(b'"') => self.parse_string(),
            Some(b'-' | b'0'..=b'9') => self.parse_number(),
            Some(b't') => self.parse_literal(b"true"),
            Some(b'f') => self.parse_literal(b"false"),
            Some(b'n') => self.parse_literal(b"null"),
            Some(other) => Err(self.err(format!(
                "Unexpected character '{}' while parsing JSON value",
                other as char
            ))),
            None => Err(self.err("Unexpected end of input while expecting JSON value")),
        }
    }

    fn parse_object(&mut self, depth: usize) -> Result<(), JsonParseError> {
        self.advance_ascii(); // '{'
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.advance_ascii();
            return Ok(());
        }

        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(self.err("Expected string key in JSON object"));
            }
            self.parse_string()?;

            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(self.err("Expected ':' after JSON object key"));
            }
            self.advance_ascii();

            self.parse_value(depth)?;

            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.advance_ascii();
                }
                Some(b'}') => {
                    self.advance_ascii();
                    return Ok(());
                }
                Some(other) => {
                    return Err(self.err(format!(
                        "Expected ',' or '}}' in JSON object, found '{}'",
                        other as char
                    )));
                }
                None => return Err(self.err("Unterminated JSON object")),
            }
        }
    }

    fn parse_array(&mut self, depth: usize) -> Result<(), JsonParseError> {
        self.advance_ascii(); // '['
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.advance_ascii();
            return Ok(());
        }

        loop {
            self.parse_value(depth)?;
            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.advance_ascii();
                }
                Some(b']') => {
                    self.advance_ascii();
                    return Ok(());
                }
                Some(other) => {
                    return Err(self.err(format!(
                        "Expected ',' or ']' in JSON array, found '{}'",
                        other as char
                    )));
                }
                None => return Err(self.err("Unterminated JSON array")),
            }
        }
    }

    fn parse_string(&mut self) -> Result<(), JsonParseError> {
        self.advance_ascii(); // '"'
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                self.advance_ascii();
                return Ok(());
            }
            if b == b'\\' {
                self.advance_ascii();
                match self.peek() {
                    Some(b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't') => {
                        self.advance_ascii();
                    }
                    Some(b'u') => {
                        self.advance_ascii();
                        for _ in 0..4 {
                            match self.peek() {
                                Some(h) if h.is_ascii_hexdigit() => self.advance_ascii(),
                                _ => {
                                    return Err(
                                        self.err("Invalid \\uXXXX unicode escape in JSON string")
                                    );
                                }
                            }
                        }
                    }
                    Some(other) => {
                        return Err(self.err(format!(
                            "Invalid escape sequence '\\{}' in JSON string",
                            other as char
                        )));
                    }
                    None => return Err(self.err("Unterminated escape sequence in JSON string")),
                }
                continue;
            }
            if b < 0x20 {
                return Err(self.err(format!(
                    "Unescaped control character 0x{b:02X} inside JSON string"
                )));
            }
            let ch = self.src[self.pos..].chars().next().unwrap();
            self.pos += ch.len_utf8();
            self.col += 1;
        }
        Err(self.err("Unterminated JSON string"))
    }

    fn parse_number(&mut self) -> Result<(), JsonParseError> {
        if self.peek() == Some(b'-') {
            self.advance_ascii();
        }
        match self.peek() {
            Some(b'0') => {
                self.advance_ascii();
                if matches!(self.peek(), Some(b'0'..=b'9')) {
                    return Err(self.err("Leading zeros are not permitted in JSON numbers"));
                }
            }
            Some(b'1'..=b'9') => {
                self.advance_ascii();
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.advance_ascii();
                }
            }
            _ => return Err(self.err("Invalid JSON number")),
        }

        if self.peek() == Some(b'.') {
            self.advance_ascii();
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(self.err("Expected digit after decimal point in JSON number"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.advance_ascii();
            }
        }

        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.advance_ascii();
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.advance_ascii();
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(self.err("Expected digit in JSON number exponent"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.advance_ascii();
            }
        }

        Ok(())
    }

    fn parse_literal(&mut self, expected: &[u8]) -> Result<(), JsonParseError> {
        for &eb in expected {
            if self.peek() == Some(eb) {
                self.advance_ascii();
            } else {
                let lit = std::str::from_utf8(expected).unwrap_or("literal");
                return Err(self.err(format!("Invalid JSON literal (expected '{lit}')")));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn valid_typescript_ignores_unbalanced_delimiters_in_comments_and_strings() {
        let code = concat!(
            "// unmatched ( [ {\n",
            "/* block comment with ) ] } */\n",
            "export function greet(name: string): string {\n",
            "  const a = \"unclosed (\";\n",
            "  const b = 'unclosed [';\n",
            "  const c = `unclosed {`;\n",
            "  return `${a}${b}${c}${name}`;\n",
            "}\n",
        );

        let report = validate_edited_file("src/greet.ts", code);
        assert!(report.valid, "expected valid report, got: {:?}", report.issues);
        assert!(report.issues.is_empty());
        assert_eq!(report.error_count(), 0);
        assert_eq!(report.warning_count(), 0);
    }

    #[test]
    fn valid_rust_handles_lifetimes_char_literals_raw_strings_and_nested_comments() {
        let code = concat!(
            "/* outer /* nested ( */ still comment [ */\n",
            "pub fn parse<'a>(input: &'a str) -> Option<char> {\n",
            "    let open = '(';\n",
            "    let raw = r#\"unbalanced { [ (\"#;\n",
            "    if !raw.is_empty() && !input.is_empty() { Some(open) } else { None }\n",
            "}\n",
        );

        let report = validate_edited_file("src/parser.rs", code);
        assert!(report.valid, "expected valid Rust file, got: {:?}", report.issues);
        assert!(report.issues.is_empty());
    }

    #[test]
    fn detects_mismatched_and_unclosed_delimiters() {
        let code = "function broken(a: number) {\n  const arr = [1, 2);\n";
        let report = validate_edited_file("src/broken.ts", code);
        assert!(!report.valid);
        assert!(report.error_count() >= 2);
        assert!(report
            .issues
            .iter()
            .any(|i| i.code == "unbalanced_delimiter" && i.line == Some(2)));
        assert!(report
            .issues
            .iter()
            .any(|i| i.code == "unbalanced_delimiter" && i.message.contains("Unclosed delimiter '{'")));
    }

    #[test]
    fn detects_unexpected_closing_delimiter() {
        let code = "const x = 1; }\n";
        let report = validate_edited_file("src/extra.js", code);
        assert!(!report.valid);
        assert_eq!(report.issues.len(), 1);
        assert_eq!(report.issues[0].code, "unbalanced_delimiter");
        assert_eq!(report.issues[0].line, Some(1));
        assert_eq!(report.issues[0].column, Some(14));
    }

    #[test]
    fn detects_git_conflict_markers() {
        let code = concat!(
            "const a = 1;\n",
            "<<<<<<< HEAD\n",
            "const b = 2;\n",
            "=======\n",
            "const b = 3;\n",
            ">>>>>>> feature/branch\n",
        );

        let report = validate_edited_file("src/conflicted.ts", code);
        assert!(!report.valid);
        let conflict_issues: Vec<&EditIssue> = report
            .issues
            .iter()
            .filter(|i| i.code == "conflict_marker")
            .collect();
        assert_eq!(conflict_issues.len(), 3);
        assert_eq!(conflict_issues[0].line, Some(2));
        assert_eq!(conflict_issues[1].line, Some(4));
        assert_eq!(conflict_issues[2].line, Some(6));
    }

    #[test]
    fn validates_valid_and_invalid_json_files() {
        let valid_json = "{\n  \"name\": \"oxespace\",\n  \"nums\": [0, -1.25e+3, true, false, null],\n  \"escaped\": \"line\\n\\u0041\"\n}\n";
        let ok = validate_edited_file("package.json", valid_json);
        assert!(ok.valid, "expected valid JSON, got: {:?}", ok.issues);
        assert!(ok.issues.is_empty());

        let trailing_comma = "{\"a\": 1, \"b\": [2, 3,]}\n";
        let bad1 = validate_edited_file("config.json", trailing_comma);
        assert!(!bad1.valid);
        assert_eq!(bad1.issues[0].code, "invalid_json");
        assert_eq!(bad1.issues[0].severity, EditSeverity::Error);

        let leading_zero = "{\"count\": 01}\n";
        let bad2 = validate_edited_file("config.json", leading_zero);
        assert!(!bad2.valid);
        assert_eq!(bad2.issues[0].code, "invalid_json");

        let trailing_garbage = "{\"ok\": true} extra\n";
        let bad3 = validate_edited_file("config.json", trailing_garbage);
        assert!(!bad3.valid);
        assert_eq!(bad3.issues[0].code, "invalid_json");
    }

    #[test]
    fn detects_mixed_crlf_and_lf_line_endings_as_warning() {
        let mixed = "const a = 1;\r\nconst b = 2;\nconst c = 3;\r\n";
        let report = validate_edited_file("src/mixed.ts", mixed);
        assert!(report.valid);
        assert_eq!(report.warning_count(), 1);
        assert_eq!(report.issues[0].severity, EditSeverity::Warning);
        assert_eq!(report.issues[0].code, "mixed_line_endings");
        assert_eq!(report.issues[0].line, Some(2));
    }

    #[test]
    fn detects_trailing_and_embedded_nul_bytes() {
        let trailing = "const a = 1;\n\0\0";
        let report1 = validate_edited_file("src/nul.ts", trailing);
        assert!(!report1.valid);
        assert!(report1
            .issues
            .iter()
            .any(|i| i.code == "trailing_nul_byte" && i.severity == EditSeverity::Error));

        let embedded = "const a = 1;\0\nconst b = 2;\n";
        let report2 = validate_edited_file("src/embedded.ts", embedded);
        assert!(!report2.valid);
        assert!(report2
            .issues
            .iter()
            .any(|i| i.code == "nul_byte" && i.line == Some(1)));
    }
}
