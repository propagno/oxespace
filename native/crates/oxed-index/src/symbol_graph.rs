//! Cross-file symbol definition and reference graph (`oxed-index`).
//!
//! Indexes exported and internal symbols across TypeScript/JavaScript, Rust, and Python
//! source files with comment/string-literal exclusion, incremental file upsert/removal,
//! unused-export detection, and related-file ranking.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// Classification of an indexed source symbol.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SymbolKind {
    Function,
    Class,
    Interface,
    TypeAlias,
    Struct,
    Enum,
    Trait,
    Const,
    Variable,
    Module,
    Method,
}

/// A symbol definition extracted from a source file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolDef {
    /// Identifier name of the symbol.
    pub name: String,
    /// Structural kind of the symbol.
    pub kind: SymbolKind,
    /// File path where the symbol is defined.
    pub path: String,
    /// 1-based line number of the symbol identifier.
    pub line: usize,
    /// 1-based character column of the symbol identifier.
    pub column: usize,
    /// Whether the symbol is exported / publicly visible outside its file.
    pub exported: bool,
}

/// A non-comment, non-string reference to a symbol identifier in a source file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolRef {
    /// Referenced symbol identifier.
    pub name: String,
    /// File path containing the reference.
    pub path: String,
    /// 1-based line number of the reference.
    pub line: usize,
    /// 1-based character column of the reference.
    pub column: usize,
}

/// A related file ranked by shared symbol definitions and references.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelatedFileHit {
    /// Related file path.
    pub path: String,
    /// Relevance score computed from direct cross-references and co-referenced symbols.
    pub score: usize,
    /// Sorted list of shared symbol names connecting the seed file to this file.
    pub shared_symbols: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum GraphLang {
    TypeScriptJs,
    Rust,
    Python,
    Generic,
}

#[derive(Debug, Clone)]
enum TokenKind {
    Ident(String),
    Punct(char),
    Newline,
}

#[derive(Debug, Clone)]
struct Token {
    kind: TokenKind,
    line: usize,
    column: usize,
    line_indent: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct IndexedFile {
    defs: Vec<SymbolDef>,
    refs: Vec<SymbolRef>,
    defined_names: BTreeSet<String>,
    referenced_names: BTreeSet<String>,
}

/// Incremental cross-file symbol definition and reference graph.
#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolGraph {
    files: BTreeMap<String, IndexedFile>,
    defs_by_name: BTreeMap<String, Vec<SymbolDef>>,
    refs_by_name: BTreeMap<String, Vec<SymbolRef>>,
}

impl SymbolGraph {
    /// Creates an empty symbol graph.
    pub fn new() -> Self {
        Self::default()
    }

    /// Indexes or re-indexes a source file incrementally.
    pub fn upsert_file(&mut self, path: impl Into<String>, content: &str) {
        let path = path.into();
        if self.files.contains_key(&path) {
            self.remove_file(&path);
        }

        let lang = detect_graph_lang(&path);
        let tokens = tokenize(content, lang);
        let defs = extract_definitions(&path, lang, &tokens);
        let refs = extract_references(&path, lang, &tokens, &defs);

        let mut defined_names = BTreeSet::new();
        for def in &defs {
            defined_names.insert(def.name.clone());
            self.defs_by_name
                .entry(def.name.clone())
                .or_default()
                .push(def.clone());
        }

        let mut referenced_names = BTreeSet::new();
        for sym_ref in &refs {
            referenced_names.insert(sym_ref.name.clone());
            self.refs_by_name
                .entry(sym_ref.name.clone())
                .or_default()
                .push(sym_ref.clone());
        }

        self.files.insert(
            path,
            IndexedFile {
                defs,
                refs,
                defined_names,
                referenced_names,
            },
        );
    }

    /// Removes a file and all of its definitions and references from the graph.
    /// Returns `true` if the file was present.
    pub fn remove_file(&mut self, path: &str) -> bool {
        let Some(indexed) = self.files.remove(path) else {
            return false;
        };

        for name in indexed.defined_names {
            if let Some(list) = self.defs_by_name.get_mut(&name) {
                list.retain(|d| d.path != path);
                if list.is_empty() {
                    self.defs_by_name.remove(&name);
                }
            }
        }

        for name in indexed.referenced_names {
            if let Some(list) = self.refs_by_name.get_mut(&name) {
                list.retain(|r| r.path != path);
                if list.is_empty() {
                    self.refs_by_name.remove(&name);
                }
            }
        }

        true
    }

    /// Returns all indexed definitions for `name`, sorted by `(path, line, column)`.
    pub fn find_definitions(&self, name: &str) -> Vec<SymbolDef> {
        let mut results = self
            .defs_by_name
            .get(name)
            .cloned()
            .unwrap_or_default();
        results.sort_by(|a, b| {
            a.path
                .cmp(&b.path)
                .then(a.line.cmp(&b.line))
                .then(a.column.cmp(&b.column))
        });
        results
    }

    /// Returns all indexed references for `name` (excluding comments, string literals,
    /// and declaration sites), sorted by `(path, line, column)`.
    pub fn find_references(&self, name: &str) -> Vec<SymbolRef> {
        let mut results = self
            .refs_by_name
            .get(name)
            .cloned()
            .unwrap_or_default();
        results.sort_by(|a, b| {
            a.path
                .cmp(&b.path)
                .then(a.line.cmp(&b.line))
                .then(a.column.cmp(&b.column))
        });
        results
    }

    /// Finds exported symbols that have no references from any other indexed file.
    pub fn find_unused_exports(&self) -> Vec<SymbolDef> {
        let mut unused = Vec::new();
        for indexed in self.files.values() {
            for def in &indexed.defs {
                if !def.exported {
                    continue;
                }
                let has_external_ref = self
                    .refs_by_name
                    .get(&def.name)
                    .map(|refs| refs.iter().any(|r| r.path != def.path))
                    .unwrap_or(false);
                if !has_external_ref {
                    unused.push(def.clone());
                }
            }
        }
        unused.sort_by(|a, b| {
            a.path
                .cmp(&b.path)
                .then(a.line.cmp(&b.line))
                .then(a.column.cmp(&b.column))
                .then(a.name.cmp(&b.name))
        });
        unused
    }

    /// Ranks other indexed files related to `seed_path` by shared symbol references.
    ///
    /// Direct definition-to-reference links across `seed_path` and a candidate file carry
    /// higher weight (3) than co-referenced symbols defined elsewhere in the graph (1).
    pub fn rank_related_files(&self, seed_path: &str, limit: usize) -> Vec<RelatedFileHit> {
        if limit == 0 {
            return Vec::new();
        }
        let Some(seed) = self.files.get(seed_path) else {
            return Vec::new();
        };

        let mut hits = Vec::new();
        for (candidate_path, candidate) in &self.files {
            if candidate_path == seed_path {
                continue;
            }

            let mut score = 0usize;
            let mut shared = BTreeSet::new();

            // Seed defines a symbol referenced by candidate.
            for name in &seed.defined_names {
                if candidate.referenced_names.contains(name) {
                    score += 3;
                    shared.insert(name.clone());
                }
            }

            // Candidate defines a symbol referenced by seed.
            for name in &candidate.defined_names {
                if seed.referenced_names.contains(name) {
                    score += 3;
                    shared.insert(name.clone());
                }
            }

            // Both files reference a known symbol defined in the graph.
            for name in &seed.referenced_names {
                if !shared.contains(name)
                    && candidate.referenced_names.contains(name)
                    && self.defs_by_name.contains_key(name)
                {
                    score += 1;
                    shared.insert(name.clone());
                }
            }

            if score > 0 {
                hits.push(RelatedFileHit {
                    path: candidate_path.clone(),
                    score,
                    shared_symbols: shared.into_iter().collect(),
                });
            }
        }

        hits.sort_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then(b.shared_symbols.len().cmp(&a.shared_symbols.len()))
                .then(a.path.cmp(&b.path))
        });
        hits.truncate(limit);
        hits
    }

    /// Returns the number of indexed files.
    pub fn file_count(&self) -> usize {
        self.files.len()
    }

    /// Returns the total number of indexed symbol definitions across all files.
    pub fn definition_count(&self) -> usize {
        self.files.values().map(|f| f.defs.len()).sum()
    }

    /// Returns the total number of indexed symbol references across all files.
    pub fn reference_count(&self) -> usize {
        self.files.values().map(|f| f.refs.len()).sum()
    }

    /// Returns all definitions extracted from a specific file.
    pub fn file_definitions(&self, path: &str) -> Vec<SymbolDef> {
        self.files
            .get(path)
            .map(|f| f.defs.clone())
            .unwrap_or_default()
    }

    /// Returns all references extracted from a specific file.
    pub fn file_references(&self, path: &str) -> Vec<SymbolRef> {
        self.files
            .get(path)
            .map(|f| f.refs.clone())
            .unwrap_or_default()
    }

    /// Clears all indexed files, definitions, and references.
    pub fn clear(&mut self) {
        self.files.clear();
        self.defs_by_name.clear();
        self.refs_by_name.clear();
    }
}

fn detect_graph_lang(path: &str) -> GraphLang {
    let base = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let Some((_, ext)) = base.rsplit_once('.') else {
        return GraphLang::Generic;
    };
    match ext.to_ascii_lowercase().as_str() {
        "ts" | "tsx" | "mts" | "cts" | "js" | "jsx" | "mjs" | "cjs" => GraphLang::TypeScriptJs,
        "rs" => GraphLang::Rust,
        "py" | "pyi" => GraphLang::Python,
        _ => GraphLang::Generic,
    }
}

fn is_ident_start(ch: char, lang: GraphLang) -> bool {
    ch.is_ascii_alphabetic() || ch == '_' || (lang == GraphLang::TypeScriptJs && ch == '$')
}

fn is_ident_continue(ch: char, lang: GraphLang) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_' || (lang == GraphLang::TypeScriptJs && ch == '$')
}

fn tokenize(content: &str, lang: GraphLang) -> Vec<Token> {
    let chars: Vec<char> = content.chars().collect();
    let len = chars.len();
    let mut i = 0usize;
    let mut line = 1usize;
    let mut col = 1usize;
    let mut at_line_start = true;
    let mut line_indent = 0usize;
    let mut tokens = Vec::new();
    // Tracks brace depths inside JS/TS template literal `${...}` interpolations.
    let mut template_expr_depths: Vec<usize> = Vec::new();

    while i < len {
        let ch = chars[i];

        if ch == '\n' {
            tokens.push(Token {
                kind: TokenKind::Newline,
                line,
                column: col,
                line_indent,
            });
            i += 1;
            line += 1;
            col = 1;
            at_line_start = true;
            line_indent = 0;
            continue;
        }

        if ch == '\r' {
            i += 1;
            continue;
        }

        if ch == ' ' || ch == '\t' {
            if at_line_start {
                line_indent += if ch == '\t' { 4 } else { 1 };
            }
            i += 1;
            col += 1;
            continue;
        }

        at_line_start = false;

        // Python comments and strings
        if lang == GraphLang::Python {
            if ch == '#' {
                while i < len && chars[i] != '\n' {
                    i += 1;
                    col += 1;
                }
                continue;
            }

            if let Some(prefix_len) = python_string_prefix_len(&chars, i) {
                i += prefix_len;
                col += prefix_len;
                skip_python_string(&chars, &mut i, &mut line, &mut col);
                continue;
            }
        }

        // C-style line comments (`//`) and block comments (`/* ... */`) for TS/JS, Rust, Generic
        if lang != GraphLang::Python && ch == '/' && i + 1 < len {
            if chars[i + 1] == '/' {
                i += 2;
                col += 2;
                while i < len && chars[i] != '\n' {
                    i += 1;
                    col += 1;
                }
                continue;
            }
            if chars[i + 1] == '*' {
                let allow_nesting = lang == GraphLang::Rust;
                i += 2;
                col += 2;
                let mut depth = 1usize;
                while i < len && depth > 0 {
                    if allow_nesting && chars[i] == '/' && i + 1 < len && chars[i + 1] == '*' {
                        depth += 1;
                        i += 2;
                        col += 2;
                    } else if chars[i] == '*' && i + 1 < len && chars[i + 1] == '/' {
                        depth -= 1;
                        i += 2;
                        col += 2;
                    } else if chars[i] == '\n' {
                        i += 1;
                        line += 1;
                        col = 1;
                    } else {
                        i += 1;
                        col += 1;
                    }
                }
                continue;
            }
        }

        // Rust raw strings (r"...", r#"..."#, br#"..."#, cr#"..."#)
        if lang == GraphLang::Rust {
            if let Some((prefix_len, hashes)) = rust_raw_string_start(&chars, i) {
                i += prefix_len;
                col += prefix_len;
                skip_rust_raw_string(&chars, hashes, &mut i, &mut line, &mut col);
                continue;
            }
            // Rust byte/C string literals b"...", c"..."
            if (ch == 'b' || ch == 'c') && i + 1 < len && chars[i + 1] == '"' {
                i += 1;
                col += 1;
                skip_quoted_string(&chars, '"', &mut i, &mut line, &mut col);
                continue;
            }
            // Rust byte char literal b'x'
            if ch == 'b' && i + 1 < len && chars[i + 1] == '\'' {
                if let Some(consumed) = rust_char_literal_len(&chars, i + 1) {
                    i += 1 + consumed;
                    col += 1 + consumed;
                    continue;
                }
            }
            // Rust char literal vs lifetime
            if ch == '\'' {
                if let Some(consumed) = rust_char_literal_len(&chars, i) {
                    i += consumed;
                    col += consumed;
                    continue;
                }
            }
        }

        // Double-quoted strings (TS/JS, Rust, Generic)
        if lang != GraphLang::Python && ch == '"' {
            skip_quoted_string(&chars, '"', &mut i, &mut line, &mut col);
            continue;
        }

        // Single-quoted strings (TS/JS, Generic)
        if (lang == GraphLang::TypeScriptJs || lang == GraphLang::Generic) && ch == '\'' {
            skip_quoted_string(&chars, '\'', &mut i, &mut line, &mut col);
            continue;
        }

        // JS/TS template literals with `${ ... }` interpolation support
        if lang == GraphLang::TypeScriptJs && ch == '`' {
            i += 1;
            col += 1;
            skip_template_literal_segment(&chars, &mut i, &mut line, &mut col, &mut template_expr_depths);
            continue;
        }

        // Resume JS/TS template literal when closing `}` of `${...}`
        if lang == GraphLang::TypeScriptJs && !template_expr_depths.is_empty() {
            if ch == '{' {
                if let Some(top) = template_expr_depths.last_mut() {
                    *top += 1;
                }
            } else if ch == '}' {
                if let Some(top) = template_expr_depths.last_mut() {
                    if *top == 0 {
                        template_expr_depths.pop();
                        i += 1;
                        col += 1;
                        skip_template_literal_segment(
                            &chars,
                            &mut i,
                            &mut line,
                            &mut col,
                            &mut template_expr_depths,
                        );
                        continue;
                    } else {
                        *top -= 1;
                    }
                }
            }
        }

        // Identifier
        if is_ident_start(ch, lang) {
            let start_col = col;
            let mut ident = String::new();
            while i < len && is_ident_continue(chars[i], lang) {
                ident.push(chars[i]);
                i += 1;
                col += 1;
            }
            tokens.push(Token {
                kind: TokenKind::Ident(ident),
                line,
                column: start_col,
                line_indent,
            });
            continue;
        }

        // Punctuation
        tokens.push(Token {
            kind: TokenKind::Punct(ch),
            line,
            column: col,
            line_indent,
        });
        i += 1;
        col += 1;
    }

    tokens
}

fn python_string_prefix_len(chars: &[char], start: usize) -> Option<usize> {
    let len = chars.len();
    if start >= len {
        return None;
    }
    if chars[start] == '"' || chars[start] == '\'' {
        return Some(0);
    }
    // Up to 2 prefix chars (r, u, b, f, case-insensitive) followed by quote
    for prefix_len in 1..=2 {
        if start + prefix_len >= len {
            break;
        }
        let next = chars[start + prefix_len];
        if next == '"' || next == '\'' {
            let valid = chars[start..start + prefix_len]
                .iter()
                .all(|c| matches!(c.to_ascii_lowercase(), 'r' | 'u' | 'b' | 'f'));
            if valid {
                return Some(prefix_len);
            }
        }
    }
    None
}

fn skip_python_string(chars: &[char], i: &mut usize, line: &mut usize, col: &mut usize) {
    let len = chars.len();
    let quote = chars[*i];
    let is_triple = *i + 2 < len && chars[*i + 1] == quote && chars[*i + 2] == quote;
    if is_triple {
        *i += 3;
        *col += 3;
        while *i < len {
            if chars[*i] == '\\' && *i + 1 < len {
                if chars[*i + 1] == '\n' {
                    *i += 2;
                    *line += 1;
                    *col = 1;
                } else {
                    *i += 2;
                    *col += 2;
                }
            } else if *i + 2 < len
                && chars[*i] == quote
                && chars[*i + 1] == quote
                && chars[*i + 2] == quote
            {
                *i += 3;
                *col += 3;
                return;
            } else if chars[*i] == '\n' {
                *i += 1;
                *line += 1;
                *col = 1;
            } else {
                *i += 1;
                *col += 1;
            }
        }
    } else {
        skip_quoted_string(chars, quote, i, line, col);
    }
}

fn rust_raw_string_start(chars: &[char], start: usize) -> Option<(usize, usize)> {
    let len = chars.len();
    let mut pos = start;
    if pos >= len {
        return None;
    }
    if (chars[pos] == 'b' || chars[pos] == 'c') && pos + 1 < len && chars[pos + 1] == 'r' {
        pos += 2;
    } else if chars[pos] == 'r' {
        pos += 1;
    } else {
        return None;
    }

    let mut hashes = 0usize;
    while pos < len && chars[pos] == '#' {
        hashes += 1;
        pos += 1;
    }
    if pos < len && chars[pos] == '"' {
        Some((pos - start + 1, hashes))
    } else {
        None
    }
}

fn skip_rust_raw_string(
    chars: &[char],
    hashes: usize,
    i: &mut usize,
    line: &mut usize,
    col: &mut usize,
) {
    let len = chars.len();
    while *i < len {
        if chars[*i] == '"' {
            let mut matched = 0usize;
            while matched < hashes && *i + 1 + matched < len && chars[*i + 1 + matched] == '#' {
                matched += 1;
            }
            if matched == hashes {
                *i += 1 + hashes;
                *col += 1 + hashes;
                return;
            }
        }
        if chars[*i] == '\n' {
            *i += 1;
            *line += 1;
            *col = 1;
        } else {
            *i += 1;
            *col += 1;
        }
    }
}

fn rust_char_literal_len(chars: &[char], start: usize) -> Option<usize> {
    let len = chars.len();
    if start >= len || chars[start] != '\'' {
        return None;
    }
    if start + 1 >= len {
        return None;
    }
    if chars[start + 1] == '\\' {
        // Escaped char literal such as '\n', '\x7f', '\u{1234}'
        let mut p = start + 2;
        let limit = (start + 14).min(len);
        while p < limit {
            if chars[p] == '\'' {
                return Some(p - start + 1);
            }
            if chars[p] == '\n' {
                return None;
            }
            p += 1;
        }
        None
    } else if start + 2 < len && chars[start + 2] == '\'' && chars[start + 1] != '\n' {
        Some(3)
    } else {
        None
    }
}

fn skip_quoted_string(
    chars: &[char],
    quote: char,
    i: &mut usize,
    line: &mut usize,
    col: &mut usize,
) {
    let len = chars.len();
    *i += 1;
    *col += 1;
    while *i < len {
        if chars[*i] == '\\' && *i + 1 < len {
            if chars[*i + 1] == '\n' {
                *i += 2;
                *line += 1;
                *col = 1;
            } else {
                *i += 2;
                *col += 2;
            }
        } else if chars[*i] == quote {
            *i += 1;
            *col += 1;
            return;
        } else if chars[*i] == '\n' {
            *i += 1;
            *line += 1;
            *col = 1;
        } else {
            *i += 1;
            *col += 1;
        }
    }
}

fn skip_template_literal_segment(
    chars: &[char],
    i: &mut usize,
    line: &mut usize,
    col: &mut usize,
    expr_depths: &mut Vec<usize>,
) {
    let len = chars.len();
    while *i < len {
        if chars[*i] == '\\' && *i + 1 < len {
            if chars[*i + 1] == '\n' {
                *i += 2;
                *line += 1;
                *col = 1;
            } else {
                *i += 2;
                *col += 2;
            }
        } else if chars[*i] == '`' {
            *i += 1;
            *col += 1;
            return;
        } else if chars[*i] == '$' && *i + 1 < len && chars[*i + 1] == '{' {
            *i += 2;
            *col += 2;
            expr_depths.push(0);
            return;
        } else if chars[*i] == '\n' {
            *i += 1;
            *line += 1;
            *col = 1;
        } else {
            *i += 1;
            *col += 1;
        }
    }
}

fn extract_definitions(path: &str, lang: GraphLang, tokens: &[Token]) -> Vec<SymbolDef> {
    match lang {
        GraphLang::TypeScriptJs => extract_ts_js_defs(path, tokens),
        GraphLang::Rust => extract_rust_defs(path, tokens),
        GraphLang::Python => extract_python_defs(path, tokens),
        GraphLang::Generic => Vec::new(),
    }
}

fn token_ident(tok: &Token) -> Option<&str> {
    match &tok.kind {
        TokenKind::Ident(s) => Some(s.as_str()),
        _ => None,
    }
}

fn token_punct(tok: &Token) -> Option<char> {
    match tok.kind {
        TokenKind::Punct(c) => Some(c),
        _ => None,
    }
}

fn next_non_newline(tokens: &[Token], mut idx: usize) -> Option<usize> {
    while idx < tokens.len() {
        if !matches!(tokens[idx].kind, TokenKind::Newline) {
            return Some(idx);
        }
        idx += 1;
    }
    None
}

fn extract_ts_js_defs(path: &str, tokens: &[Token]) -> Vec<SymbolDef> {
    let mut defs = Vec::new();
    let mut named_exports = BTreeSet::new();
    let mut brace_depth = 0usize;
    let mut i = 0usize;

    while i < tokens.len() {
        match &tokens[i].kind {
            TokenKind::Punct('{') => {
                brace_depth += 1;
                i += 1;
                continue;
            }
            TokenKind::Punct('}') => {
                brace_depth = brace_depth.saturating_sub(1);
                i += 1;
                continue;
            }
            TokenKind::Newline => {
                i += 1;
                continue;
            }
            _ => {}
        }

        let Some(word) = token_ident(&tokens[i]) else {
            i += 1;
            continue;
        };

        // Only index top-level declarations (brace_depth == 0)
        if brace_depth > 0 {
            i += 1;
            continue;
        }

        let mut exported = false;
        let mut cursor = i;
        if word == "export" {
            exported = true;
            let Some(next) = next_non_newline(tokens, cursor + 1) else {
                break;
            };
            // Handle `export { foo, bar as baz }`
            if token_punct(&tokens[next]) == Some('{') {
                let mut j = next + 1;
                while j < tokens.len() && token_punct(&tokens[j]) != Some('}') {
                    if let Some(id) = token_ident(&tokens[j]) {
                        if id != "as" && id != "type" {
                            named_exports.insert(id.to_string());
                        }
                        if id == "as" {
                            // Skip alias name after `as`
                            if let Some(after_as) = next_non_newline(tokens, j + 1) {
                                j = after_as + 1;
                                continue;
                            }
                        }
                    }
                    j += 1;
                }
                i = j + 1;
                continue;
            }
            cursor = next;
        }

        // Skip modifiers: default, declare, async, abstract
        loop {
            let Some(w) = token_ident(&tokens[cursor]) else {
                break;
            };
            if matches!(w, "default" | "declare" | "async" | "abstract") {
                if let Some(next) = next_non_newline(tokens, cursor + 1) {
                    cursor = next;
                    continue;
                }
            }
            break;
        }

        let Some(decl_kw) = token_ident(&tokens[cursor]) else {
            i += 1;
            continue;
        };

        let kind = match decl_kw {
            "function" => Some(SymbolKind::Function),
            "class" => Some(SymbolKind::Class),
            "interface" => Some(SymbolKind::Interface),
            "type" => Some(SymbolKind::TypeAlias),
            "enum" => Some(SymbolKind::Enum),
            "const" => Some(SymbolKind::Const),
            "let" | "var" => Some(SymbolKind::Variable),
            "namespace" | "module" => Some(SymbolKind::Module),
            _ => None,
        };

        if let Some(kind) = kind {
            if let Some(mut name_idx) = next_non_newline(tokens, cursor + 1) {
                // Handle generator `function* gen()`
                if decl_kw == "function" && token_punct(&tokens[name_idx]) == Some('*') {
                    if let Some(after_star) = next_non_newline(tokens, name_idx + 1) {
                        name_idx = after_star;
                    }
                }
                if let Some(name) = token_ident(&tokens[name_idx]) {
                    if !is_ts_js_keyword(name) {
                        defs.push(SymbolDef {
                            name: name.to_string(),
                            kind,
                            path: path.to_string(),
                            line: tokens[name_idx].line,
                            column: tokens[name_idx].column,
                            exported,
                        });
                        i = name_idx + 1;
                        continue;
                    }
                }
            }
        }

        i += 1;
    }

    // Apply `export { localSym }` retroactively to local definitions
    for def in &mut defs {
        if named_exports.contains(&def.name) {
            def.exported = true;
        }
    }

    defs
}

fn extract_rust_defs(path: &str, tokens: &[Token]) -> Vec<SymbolDef> {
    let mut defs = Vec::new();
    let mut brace_depth = 0usize;
    let mut impl_depths: Vec<usize> = Vec::new();
    let mut pending_impl = false;
    let mut i = 0usize;

    while i < tokens.len() {
        match &tokens[i].kind {
            TokenKind::Punct('{') => {
                brace_depth += 1;
                if pending_impl {
                    impl_depths.push(brace_depth);
                    pending_impl = false;
                }
                i += 1;
                continue;
            }
            TokenKind::Punct('}') => {
                if impl_depths.last().copied() == Some(brace_depth) {
                    impl_depths.pop();
                }
                brace_depth = brace_depth.saturating_sub(1);
                i += 1;
                continue;
            }
            TokenKind::Punct(';') => {
                pending_impl = false;
                i += 1;
                continue;
            }
            TokenKind::Newline => {
                i += 1;
                continue;
            }
            _ => {}
        }

        let Some(word) = token_ident(&tokens[i]) else {
            i += 1;
            continue;
        };

        if word == "impl" && brace_depth == 0 {
            pending_impl = true;
            i += 1;
            continue;
        }

        let in_impl_body = impl_depths.last().copied() == Some(brace_depth);
        if brace_depth > 0 && !in_impl_body {
            i += 1;
            continue;
        }

        let mut exported = false;
        let mut cursor = i;
        if word == "pub" {
            exported = true;
            let Some(mut next) = next_non_newline(tokens, cursor + 1) else {
                break;
            };
            // Skip visibility restriction like `pub(crate)` or `pub(super)`
            if token_punct(&tokens[next]) == Some('(') {
                let mut paren = 1usize;
                next += 1;
                while next < tokens.len() && paren > 0 {
                    match token_punct(&tokens[next]) {
                        Some('(') => paren += 1,
                        Some(')') => paren -= 1,
                        _ => {}
                    }
                    next += 1;
                }
                let Some(after_vis) = next_non_newline(tokens, next) else {
                    break;
                };
                cursor = after_vis;
            } else {
                cursor = next;
            }
        }

        // Skip modifiers: default, async, unsafe, extern, const (when followed by fn)
        loop {
            let Some(w) = token_ident(&tokens[cursor]) else {
                break;
            };
            if matches!(w, "default" | "async" | "unsafe" | "extern") {
                if let Some(next) = next_non_newline(tokens, cursor + 1) {
                    cursor = next;
                    continue;
                }
            }
            if w == "const" {
                if let Some(next) = next_non_newline(tokens, cursor + 1) {
                    if matches!(token_ident(&tokens[next]), Some("fn" | "unsafe")) {
                        cursor = next;
                        continue;
                    }
                }
            }
            break;
        }

        let Some(decl_kw) = token_ident(&tokens[cursor]) else {
            i += 1;
            continue;
        };

        let kind = match decl_kw {
            "fn" => Some(if in_impl_body {
                SymbolKind::Method
            } else {
                SymbolKind::Function
            }),
            "struct" if !in_impl_body => Some(SymbolKind::Struct),
            "enum" if !in_impl_body => Some(SymbolKind::Enum),
            "trait" if !in_impl_body => Some(SymbolKind::Trait),
            "type" if !in_impl_body => Some(SymbolKind::TypeAlias),
            "const" => Some(SymbolKind::Const),
            "static" if !in_impl_body => Some(SymbolKind::Variable),
            "mod" if !in_impl_body => Some(SymbolKind::Module),
            _ => None,
        };

        if let Some(kind) = kind {
            if let Some(name_idx) = next_non_newline(tokens, cursor + 1) {
                if let Some(name) = token_ident(&tokens[name_idx]) {
                    if !is_rust_keyword(name) {
                        defs.push(SymbolDef {
                            name: name.to_string(),
                            kind,
                            path: path.to_string(),
                            line: tokens[name_idx].line,
                            column: tokens[name_idx].column,
                            exported,
                        });
                        i = name_idx + 1;
                        continue;
                    }
                }
            }
        }

        i += 1;
    }

    defs
}

fn extract_python_defs(path: &str, tokens: &[Token]) -> Vec<SymbolDef> {
    let mut defs = Vec::new();
    let mut i = 0usize;
    let mut class_indent: Option<usize> = None;

    while i < tokens.len() {
        // Process start of each logical line
        while i < tokens.len() && matches!(tokens[i].kind, TokenKind::Newline) {
            i += 1;
        }
        if i >= tokens.len() {
            break;
        }

        let line_start = i;
        let indent = tokens[line_start].line_indent;

        if let Some(c_indent) = class_indent {
            if indent <= c_indent {
                class_indent = None;
            }
        }

        if let Some(word) = token_ident(&tokens[line_start]) {
            if word == "class" && indent == 0 {
                if let Some(name_idx) = next_non_newline(tokens, line_start + 1) {
                    if tokens[name_idx].line == tokens[line_start].line {
                        if let Some(name) = token_ident(&tokens[name_idx]) {
                            defs.push(SymbolDef {
                                name: name.to_string(),
                                kind: SymbolKind::Class,
                                path: path.to_string(),
                                line: tokens[name_idx].line,
                                column: tokens[name_idx].column,
                                exported: !name.starts_with('_'),
                            });
                            class_indent = Some(indent);
                        }
                    }
                }
            } else if word == "def" || word == "async" {
                let def_idx = if word == "async" {
                    next_non_newline(tokens, line_start + 1).filter(|&idx| {
                        tokens[idx].line == tokens[line_start].line
                            && token_ident(&tokens[idx]) == Some("def")
                    })
                } else {
                    Some(line_start)
                };

                if let Some(d_idx) = def_idx {
                    if let Some(name_idx) = next_non_newline(tokens, d_idx + 1) {
                        if tokens[name_idx].line == tokens[d_idx].line {
                            if let Some(name) = token_ident(&tokens[name_idx]) {
                                if indent == 0 {
                                    defs.push(SymbolDef {
                                        name: name.to_string(),
                                        kind: SymbolKind::Function,
                                        path: path.to_string(),
                                        line: tokens[name_idx].line,
                                        column: tokens[name_idx].column,
                                        exported: !name.starts_with('_'),
                                    });
                                } else if class_indent.is_some() {
                                    defs.push(SymbolDef {
                                        name: name.to_string(),
                                        kind: SymbolKind::Method,
                                        path: path.to_string(),
                                        line: tokens[name_idx].line,
                                        column: tokens[name_idx].column,
                                        exported: false,
                                    });
                                }
                            }
                        }
                    }
                }
            } else if indent == 0 && !is_python_keyword(word) {
                // Top-level assignment `NAME = ...` or `NAME: Type = ...`
                if let Some(next_idx) = next_non_newline(tokens, line_start + 1) {
                    if tokens[next_idx].line == tokens[line_start].line {
                        let is_assign = matches!(token_punct(&tokens[next_idx]), Some('=' | ':'))
                            && !(token_punct(&tokens[next_idx]) == Some('=')
                                && next_idx + 1 < tokens.len()
                                && token_punct(&tokens[next_idx + 1]) == Some('='));
                        if is_assign && !(word.starts_with("__") && word.ends_with("__")) {
                            let is_const = word
                                .chars()
                                .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
                                && word.chars().any(|c| c.is_ascii_uppercase());
                            defs.push(SymbolDef {
                                name: word.to_string(),
                                kind: if is_const {
                                    SymbolKind::Const
                                } else {
                                    SymbolKind::Variable
                                },
                                path: path.to_string(),
                                line: tokens[line_start].line,
                                column: tokens[line_start].column,
                                exported: !word.starts_with('_'),
                            });
                        }
                    }
                }
            }
        }

        // Advance to next newline
        while i < tokens.len() && !matches!(tokens[i].kind, TokenKind::Newline) {
            i += 1;
        }
    }

    defs
}

fn extract_references(
    path: &str,
    lang: GraphLang,
    tokens: &[Token],
    defs: &[SymbolDef],
) -> Vec<SymbolRef> {
    let def_positions: BTreeSet<(usize, usize)> = defs.iter().map(|d| (d.line, d.column)).collect();
    let mut refs = Vec::new();

    for tok in tokens {
        let TokenKind::Ident(ref name) = tok.kind else {
            continue;
        };
        if def_positions.contains(&(tok.line, tok.column)) {
            continue;
        }
        if is_keyword(name, lang) {
            continue;
        }
        refs.push(SymbolRef {
            name: name.clone(),
            path: path.to_string(),
            line: tok.line,
            column: tok.column,
        });
    }

    refs
}

fn is_keyword(word: &str, lang: GraphLang) -> bool {
    match lang {
        GraphLang::TypeScriptJs => is_ts_js_keyword(word),
        GraphLang::Rust => is_rust_keyword(word),
        GraphLang::Python => is_python_keyword(word),
        GraphLang::Generic => false,
    }
}

fn is_ts_js_keyword(word: &str) -> bool {
    matches!(
        word,
        "abstract"
            | "any"
            | "as"
            | "async"
            | "await"
            | "boolean"
            | "break"
            | "case"
            | "catch"
            | "class"
            | "const"
            | "continue"
            | "debugger"
            | "declare"
            | "default"
            | "delete"
            | "do"
            | "else"
            | "enum"
            | "export"
            | "extends"
            | "false"
            | "finally"
            | "for"
            | "from"
            | "function"
            | "get"
            | "if"
            | "implements"
            | "import"
            | "in"
            | "infer"
            | "instanceof"
            | "interface"
            | "is"
            | "keyof"
            | "let"
            | "module"
            | "namespace"
            | "never"
            | "new"
            | "null"
            | "number"
            | "object"
            | "of"
            | "override"
            | "package"
            | "private"
            | "protected"
            | "public"
            | "readonly"
            | "return"
            | "satisfies"
            | "set"
            | "static"
            | "string"
            | "super"
            | "switch"
            | "symbol"
            | "this"
            | "throw"
            | "true"
            | "try"
            | "type"
            | "typeof"
            | "undefined"
            | "unknown"
            | "var"
            | "void"
            | "while"
            | "with"
            | "yield"
    )
}

fn is_rust_keyword(word: &str) -> bool {
    matches!(
        word,
        "as" | "async"
            | "await"
            | "break"
            | "const"
            | "continue"
            | "crate"
            | "dyn"
            | "else"
            | "enum"
            | "extern"
            | "false"
            | "fn"
            | "for"
            | "if"
            | "impl"
            | "in"
            | "let"
            | "loop"
            | "match"
            | "mod"
            | "move"
            | "mut"
            | "pub"
            | "ref"
            | "return"
            | "self"
            | "Self"
            | "static"
            | "struct"
            | "super"
            | "trait"
            | "true"
            | "type"
            | "unsafe"
            | "use"
            | "where"
            | "while"
            | "bool"
            | "char"
            | "str"
            | "u8"
            | "u16"
            | "u32"
            | "u64"
            | "u128"
            | "usize"
            | "i8"
            | "i16"
            | "i32"
            | "i64"
            | "i128"
            | "isize"
            | "f32"
            | "f64"
    )
}

fn is_python_keyword(word: &str) -> bool {
    matches!(
        word,
        "False"
            | "None"
            | "True"
            | "and"
            | "as"
            | "assert"
            | "async"
            | "await"
            | "break"
            | "class"
            | "continue"
            | "def"
            | "del"
            | "elif"
            | "else"
            | "except"
            | "finally"
            | "for"
            | "from"
            | "global"
            | "if"
            | "import"
            | "in"
            | "is"
            | "lambda"
            | "nonlocal"
            | "not"
            | "or"
            | "pass"
            | "raise"
            | "return"
            | "self"
            | "try"
            | "while"
            | "with"
            | "yield"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_typescript_rust_and_python_symbols() {
        let mut graph = SymbolGraph::new();

        graph.upsert_file(
            "src/auth.ts",
            r#"
export interface AuthSession {
    token: string;
}

export async function createSession(user: string): Promise<AuthSession> {
    return buildInternal(user);
}

function buildInternal(user: string): AuthSession {
    return { token: user };
}

const localHelper = 42;
export { localHelper };
"#,
        );

        graph.upsert_file(
            "src/engine.rs",
            r#"
pub struct EngineConfig {
    pub workers: usize,
}

pub(crate) fn start_engine(cfg: EngineConfig) -> usize {
    internal_boot(cfg.workers)
}

fn internal_boot(n: usize) -> usize {
    n
}

impl EngineConfig {
    pub fn default_workers() -> usize {
        4
    }
}
"#,
        );

        graph.upsert_file(
            "scripts/pipeline.py",
            r#"
MAX_RETRIES = 3

class PipelineRunner:
    def run(self):
        return _helper()

def execute_job(name):
    return PipelineRunner().run()

def _helper():
    return MAX_RETRIES
"#,
        );

        assert_eq!(graph.file_count(), 3);

        // TypeScript definitions
        let auth_session = graph.find_definitions("AuthSession");
        assert_eq!(auth_session.len(), 1);
        assert_eq!(auth_session[0].kind, SymbolKind::Interface);
        assert!(auth_session[0].exported);

        let build_internal = graph.find_definitions("buildInternal");
        assert_eq!(build_internal.len(), 1);
        assert_eq!(build_internal[0].kind, SymbolKind::Function);
        assert!(!build_internal[0].exported);

        let local_helper = graph.find_definitions("localHelper");
        assert_eq!(local_helper.len(), 1);
        assert!(local_helper[0].exported);

        // Rust definitions
        let engine_cfg = graph.find_definitions("EngineConfig");
        assert_eq!(engine_cfg.len(), 1);
        assert_eq!(engine_cfg[0].kind, SymbolKind::Struct);
        assert!(engine_cfg[0].exported);

        let internal_boot = graph.find_definitions("internal_boot");
        assert_eq!(internal_boot.len(), 1);
        assert!(!internal_boot[0].exported);

        let default_workers = graph.find_definitions("default_workers");
        assert_eq!(default_workers.len(), 1);
        assert_eq!(default_workers[0].kind, SymbolKind::Method);
        assert!(default_workers[0].exported);

        // Python definitions
        let max_retries = graph.find_definitions("MAX_RETRIES");
        assert_eq!(max_retries.len(), 1);
        assert_eq!(max_retries[0].kind, SymbolKind::Const);
        assert!(max_retries[0].exported);

        let runner = graph.find_definitions("PipelineRunner");
        assert_eq!(runner.len(), 1);
        assert_eq!(runner[0].kind, SymbolKind::Class);
        assert!(runner[0].exported);

        let py_helper = graph.find_definitions("_helper");
        assert_eq!(py_helper.len(), 1);
        assert!(!py_helper[0].exported);
    }

    #[test]
    fn excludes_comments_and_string_literals_from_references() {
        let mut graph = SymbolGraph::new();

        graph.upsert_file(
            "src/a.ts",
            r#"
export function targetSymbol() {
    return 1;
}
"#,
        );

        graph.upsert_file(
            "src/b.ts",
            r#"
// targetSymbol in line comment
/* targetSymbol in block comment */
const s1 = "targetSymbol in double quotes";
const s2 = 'targetSymbol in single quotes';
const s3 = `targetSymbol in template literal ${targetSymbol()}`;
"#,
        );

        graph.upsert_file(
            "src/c.rs",
            r##"
// targetSymbol in rust comment
/* outer /* nested targetSymbol */ targetSymbol */
fn demo() {
    let a = "targetSymbol";
    let b = r#"targetSymbol"#;
    let _c = 'x';
    let _live = targetSymbol();
}
"##,
        );

        graph.upsert_file(
            "src/d.py",
            r#"
# targetSymbol in python comment
"""
targetSymbol in docstring
"""
x = "targetSymbol"
y = targetSymbol()
"#,
        );

        let refs = graph.find_references("targetSymbol");
        // Exactly 1 real reference in b.ts (inside `${targetSymbol()}`), 1 in c.rs, 1 in d.py
        assert_eq!(refs.len(), 3);
        assert_eq!(refs[0].path, "src/b.ts");
        assert_eq!(refs[1].path, "src/c.rs");
        assert_eq!(refs[2].path, "src/d.py");
    }

    #[test]
    fn detects_unused_exports_and_updates_incrementally() {
        let mut graph = SymbolGraph::new();

        graph.upsert_file(
            "src/lib.ts",
            r#"
export function usedFn() {
    return unusedFn();
}

export function unusedFn() {
    return 1;
}

function privateFn() {
    return 2;
}
"#,
        );

        graph.upsert_file(
            "src/app.ts",
            r#"
import { usedFn } from './lib';
usedFn();
"#,
        );

        // `unusedFn` is referenced inside `src/lib.ts` only, so it is still an unused export.
        // `privateFn` is not exported, so it should not appear in unused exports.
        let unused = graph.find_unused_exports();
        let names: Vec<&str> = unused.iter().map(|d| d.name.as_str()).collect();
        assert_eq!(names, vec!["unusedFn"]);

        // Now reference `unusedFn` from `src/app.ts` via incremental upsert.
        graph.upsert_file(
            "src/app.ts",
            r#"
import { usedFn, unusedFn } from './lib';
usedFn();
unusedFn();
"#,
        );
        assert!(graph.find_unused_exports().is_empty());

        // Removing `src/app.ts` restores both exports as unused.
        assert!(graph.remove_file("src/app.ts"));
        assert!(!graph.remove_file("src/app.ts"));
        let unused_after_remove: Vec<String> = graph
            .find_unused_exports()
            .into_iter()
            .map(|d| d.name)
            .collect();
        assert_eq!(unused_after_remove, vec!["usedFn", "unusedFn"]);
    }

    #[test]
    fn ranks_related_files_by_shared_symbol_references() {
        let mut graph = SymbolGraph::new();

        graph.upsert_file(
            "src/core.ts",
            r#"
export function parseConfig() {}
export function validateConfig() {}
export function buildRuntime() {}
"#,
        );

        graph.upsert_file(
            "src/cli.ts",
            r#"
import { parseConfig, validateConfig, buildRuntime } from './core';
parseConfig();
validateConfig();
buildRuntime();
"#,
        );

        graph.upsert_file(
            "src/server.ts",
            r#"
import { parseConfig } from './core';
parseConfig();
"#,
        );

        graph.upsert_file(
            "src/unrelated.ts",
            r#"
export function totallySeparate() {}
"#,
        );

        let related = graph.rank_related_files("src/core.ts", 10);
        assert_eq!(related.len(), 2);
        assert_eq!(related[0].path, "src/cli.ts");
        assert_eq!(related[0].score, 9);
        assert_eq!(
            related[0].shared_symbols,
            vec!["buildRuntime", "parseConfig", "validateConfig"]
        );
        assert_eq!(related[1].path, "src/server.ts");
        assert_eq!(related[1].score, 3);
        assert_eq!(related[1].shared_symbols, vec!["parseConfig"]);

        // Limit is respected
        let top_one = graph.rank_related_files("src/core.ts", 1);
        assert_eq!(top_one.len(), 1);
        assert_eq!(top_one[0].path, "src/cli.ts");

        // Co-referencing files (`cli.ts` and `server.ts` both reference `parseConfig`)
        let cli_related = graph.rank_related_files("src/cli.ts", 10);
        assert_eq!(cli_related.len(), 2);
        assert_eq!(cli_related[0].path, "src/core.ts");
        assert_eq!(cli_related[1].path, "src/server.ts");
        assert_eq!(cli_related[1].score, 1);
        assert_eq!(cli_related[1].shared_symbols, vec!["parseConfig"]);
    }
}
