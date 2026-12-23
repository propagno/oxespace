//! Structural, symbol-aligned code chunker and AI context token-budget packer (`oxed-index`).

use serde::{Deserialize, Serialize};

/// Supported source languages detected by file extension.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceLanguage {
    TypeScript,
    JavaScript,
    Rust,
    Python,
    Go,
    Sql,
    Kotlin,
    Markdown,
    Generic,
}

/// Structural classification of a [`CodeChunk`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChunkKind {
    Function,
    Class,
    Interface,
    Struct,
    Enum,
    Trait,
    Impl,
    Module,
    Table,
    Heading,
    Imports,
    Block,
}

/// Configuration for [`chunk_source_file`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChunkOptions {
    /// Maximum estimated tokens per emitted chunk (0 disables splitting).
    pub max_chunk_tokens: usize,
    /// When `true`, prepends the file's leading import header to symbol chunks.
    pub preserve_imports: bool,
    /// Number of overlapping lines when an oversized symbol chunk is split.
    pub overlap_lines: usize,
}

impl Default for ChunkOptions {
    fn default() -> Self {
        Self {
            max_chunk_tokens: 512,
            preserve_imports: true,
            overlap_lines: 0,
        }
    }
}

/// A single symbol-aligned or block-aligned slice of a source file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CodeChunk {
    /// File path associated with this chunk.
    pub path: String,
    /// Detected source language.
    pub language: SourceLanguage,
    /// 1-based inclusive starting line number in the original file.
    pub start_line: usize,
    /// 1-based inclusive ending line number in the original file.
    pub end_line: usize,
    /// Extracted symbol or heading name, if applicable.
    pub symbol_name: Option<String>,
    /// Structural kind of the chunk.
    pub kind: ChunkKind,
    /// Chunk text (including preserved import header when enabled).
    pub content: String,
    /// Approximate LLM token count for `content`.
    pub estimated_tokens: usize,
    /// Packing priority (higher values are packed first by [`pack_chunks_to_budget`]).
    pub priority: i32,
}

/// Result of packing chunks into a target AI context token budget.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackedContext {
    /// Selected chunks in priority-packed order.
    pub chunks: Vec<CodeChunk>,
    /// Sum of `estimated_tokens` across all included chunks.
    pub total_tokens: usize,
    /// Maximum token budget requested.
    pub max_tokens: usize,
    /// Number of chunks skipped because they did not fit without mid-chunk splitting.
    pub dropped_chunks: usize,
    /// Number of oversized chunks (`estimated_tokens > max_tokens`) that were trimmed to fit.
    pub truncated_chunks: usize,
}

#[derive(Debug, Clone)]
struct SymbolBoundary {
    start_idx: usize,
    kind: ChunkKind,
    symbol_name: String,
}

/// Detects [`SourceLanguage`] from a file path's extension.
pub fn detect_language(path: &str) -> SourceLanguage {
    let base = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let ext = match base.rsplit_once('.') {
        Some((_, e)) => e.to_ascii_lowercase(),
        None => return SourceLanguage::Generic,
    };

    match ext.as_str() {
        "ts" | "tsx" | "mts" | "cts" => SourceLanguage::TypeScript,
        "js" | "jsx" | "mjs" | "cjs" => SourceLanguage::JavaScript,
        "rs" => SourceLanguage::Rust,
        "py" | "pyi" => SourceLanguage::Python,
        "go" => SourceLanguage::Go,
        "sql" | "ddl" | "dml" => SourceLanguage::Sql,
        "kt" | "kts" => SourceLanguage::Kotlin,
        "md" | "markdown" | "mdx" => SourceLanguage::Markdown,
        _ => SourceLanguage::Generic,
    }
}

/// Estimates LLM token count using a UTF-8 safe ~4 characters per token heuristic.
pub fn estimate_tokens(text: &str) -> usize {
    let chars = text.chars().count();
    if chars == 0 {
        0
    } else {
        (chars + 3) / 4
    }
}

/// Splits a source file into logical, symbol-aligned [`CodeChunk`] values.
pub fn chunk_source_file(path: &str, content: &str, options: &ChunkOptions) -> Vec<CodeChunk> {
    if content.trim().is_empty() {
        return Vec::new();
    }

    let language = detect_language(path);
    let lines: Vec<&str> = content
        .lines()
        .map(|line| line.trim_end_matches('\r'))
        .collect();
    if lines.is_empty() {
        return Vec::new();
    }

    let import_info = extract_import_header(language, &lines);
    let code_start = import_info
        .as_ref()
        .map(|(last_idx, _)| last_idx + 1)
        .unwrap_or(0);

    let boundaries = find_symbol_boundaries(language, &lines, code_start);
    let mut chunks = Vec::new();

    if boundaries.is_empty() {
        if code_start < lines.len() && has_non_blank(&lines[code_start..]) {
            let (s, e) = trim_blank_bounds(&lines, code_start, lines.len() - 1);
            let header = if options.preserve_imports {
                import_info.as_ref().map(|(_, h)| h.as_str())
            } else {
                None
            };
            push_chunk_or_split(
                &mut chunks,
                path,
                language,
                &lines,
                s,
                e,
                None,
                ChunkKind::Block,
                header,
                options,
            );
        } else if let Some((last_idx, header)) = import_info {
            let (s, e) = trim_blank_bounds(&lines, 0, last_idx);
            let tokens = estimate_tokens(&header);
            chunks.push(CodeChunk {
                path: path.to_string(),
                language,
                start_line: s + 1,
                end_line: e + 1,
                symbol_name: None,
                kind: ChunkKind::Imports,
                content: header,
                estimated_tokens: tokens,
                priority: default_priority(ChunkKind::Imports),
            });
        }
        return chunks;
    }

    // Emit any non-blank preamble code between imports and the first symbol.
    if boundaries[0].start_idx > code_start
        && has_non_blank(&lines[code_start..boundaries[0].start_idx])
    {
        let (s, e) = trim_blank_bounds(&lines, code_start, boundaries[0].start_idx - 1);
        let header = if options.preserve_imports {
            import_info.as_ref().map(|(_, h)| h.as_str())
        } else {
            None
        };
        push_chunk_or_split(
            &mut chunks,
            path,
            language,
            &lines,
            s,
            e,
            None,
            ChunkKind::Block,
            header,
            options,
        );
    } else if !options.preserve_imports {
        if let Some((last_idx, header)) = &import_info {
            let (s, e) = trim_blank_bounds(&lines, 0, *last_idx);
            let tokens = estimate_tokens(header);
            chunks.push(CodeChunk {
                path: path.to_string(),
                language,
                start_line: s + 1,
                end_line: e + 1,
                symbol_name: None,
                kind: ChunkKind::Imports,
                content: header.clone(),
                estimated_tokens: tokens,
                priority: default_priority(ChunkKind::Imports),
            });
        }
    }

    let preserved_header = if options.preserve_imports {
        import_info.as_ref().map(|(_, h)| h.as_str())
    } else {
        None
    };

    for (idx, boundary) in boundaries.iter().enumerate() {
        let raw_end = if idx + 1 < boundaries.len() {
            boundaries[idx + 1].start_idx.saturating_sub(1)
        } else {
            lines.len() - 1
        };
        if boundary.start_idx > raw_end {
            continue;
        }
        let (s, e) = trim_blank_bounds(&lines, boundary.start_idx, raw_end);
        push_chunk_or_split(
            &mut chunks,
            path,
            language,
            &lines,
            s,
            e,
            Some(boundary.symbol_name.clone()),
            boundary.kind,
            preserved_header,
            options,
        );
    }

    chunks
}

/// Greedily packs highest-priority chunks within `max_tokens` without splitting
/// normal-sized chunks mid-chunk. Only oversized chunks (`estimated_tokens > max_tokens`)
/// are trimmed on line/UTF-8 boundaries to fit available budget.
pub fn pack_chunks_to_budget(chunks: Vec<CodeChunk>, max_tokens: usize) -> PackedContext {
    if max_tokens == 0 {
        return PackedContext {
            dropped_chunks: chunks.len(),
            chunks: Vec::new(),
            total_tokens: 0,
            max_tokens: 0,
            truncated_chunks: 0,
        };
    }

    let mut indexed: Vec<(usize, CodeChunk)> = chunks.into_iter().enumerate().collect();
    indexed.sort_by(|(idx_a, a), (idx_b, b)| {
        b.priority
            .cmp(&a.priority)
            .then_with(|| idx_a.cmp(idx_b))
    });

    let mut packed = Vec::new();
    let mut total_tokens = 0usize;
    let mut remaining = max_tokens;
    let mut dropped_chunks = 0usize;
    let mut truncated_chunks = 0usize;

    for (_, mut chunk) in indexed {
        let cost = chunk.estimated_tokens;
        if cost <= remaining {
            total_tokens += cost;
            remaining -= cost;
            packed.push(chunk);
        } else if cost > max_tokens && remaining > 0 {
            if let Some(trimmed) = truncate_chunk_to_budget(&mut chunk, remaining) {
                total_tokens += trimmed;
                remaining = remaining.saturating_sub(trimmed);
                truncated_chunks += 1;
                packed.push(chunk);
            } else {
                dropped_chunks += 1;
            }
        } else {
            dropped_chunks += 1;
        }
    }

    PackedContext {
        chunks: packed,
        total_tokens,
        max_tokens,
        dropped_chunks,
        truncated_chunks,
    }
}

fn truncate_chunk_to_budget(chunk: &mut CodeChunk, budget_tokens: usize) -> Option<usize> {
    if budget_tokens == 0 {
        return None;
    }

    let lines: Vec<&str> = chunk.content.lines().collect();
    let mut kept = Vec::new();
    let mut used = 0usize;

    for line in &lines {
        let candidate = if kept.is_empty() {
            (*line).to_string()
        } else {
            format!("{}\n{line}", kept.join("\n"))
        };
        let tokens = estimate_tokens(&candidate);
        if tokens <= budget_tokens {
            kept.push(*line);
            used = tokens;
        } else {
            break;
        }
    }

    if !kept.is_empty() {
        let kept_len = kept.len();
        chunk.content = kept.join("\n");
        chunk.end_line = chunk.start_line + kept_len.saturating_sub(1);
        chunk.estimated_tokens = used;
        return Some(used);
    }

    // Single line exceeds budget: truncate safely on UTF-8 char boundaries.
    let max_chars = budget_tokens.saturating_mul(4);
    let truncated: String = chunk.content.chars().take(max_chars).collect();
    if truncated.is_empty() {
        return None;
    }
    let tokens = estimate_tokens(&truncated);
    if tokens > budget_tokens {
        return None;
    }
    chunk.content = truncated;
    chunk.end_line = chunk.start_line;
    chunk.estimated_tokens = tokens;
    Some(tokens)
}

#[allow(clippy::too_many_arguments)]
fn push_chunk_or_split(
    out: &mut Vec<CodeChunk>,
    path: &str,
    language: SourceLanguage,
    lines: &[&str],
    start_idx: usize,
    end_idx: usize,
    symbol_name: Option<String>,
    kind: ChunkKind,
    import_header: Option<&str>,
    options: &ChunkOptions,
) {
    let body = lines[start_idx..=end_idx].join("\n");
    let full_content = attach_header(import_header, &body);
    let full_tokens = estimate_tokens(&full_content);

    if options.max_chunk_tokens == 0 || full_tokens <= options.max_chunk_tokens {
        out.push(CodeChunk {
            path: path.to_string(),
            language,
            start_line: start_idx + 1,
            end_line: end_idx + 1,
            symbol_name,
            kind,
            content: full_content,
            estimated_tokens: full_tokens,
            priority: default_priority(kind),
        });
        return;
    }

    let header_tokens = import_header
        .map(|h| estimate_tokens(h) + 1)
        .unwrap_or(0);
    let body_budget = options
        .max_chunk_tokens
        .saturating_sub(header_tokens)
        .max(1);

    let mut cur = start_idx;
    while cur <= end_idx {
        let mut slice_end = cur;
        let mut acc_chars = lines[cur].chars().count();

        while slice_end + 1 <= end_idx {
            let next_chars = lines[slice_end + 1].chars().count() + 1;
            let next_tokens = (acc_chars + next_chars + 3) / 4;
            if next_tokens > body_budget {
                break;
            }
            acc_chars += next_chars;
            slice_end += 1;
        }

        let part_body = lines[cur..=slice_end].join("\n");
        let part_content = attach_header(import_header, &part_body);
        let part_tokens = estimate_tokens(&part_content);

        out.push(CodeChunk {
            path: path.to_string(),
            language,
            start_line: cur + 1,
            end_line: slice_end + 1,
            symbol_name: symbol_name.clone(),
            kind,
            content: part_content,
            estimated_tokens: part_tokens,
            priority: default_priority(kind),
        });

        if slice_end >= end_idx {
            break;
        }
        let step_back = options.overlap_lines.min(slice_end - cur);
        cur = (slice_end + 1).saturating_sub(step_back);
    }
}

fn attach_header(import_header: Option<&str>, body: &str) -> String {
    match import_header {
        Some(header) if !header.is_empty() => format!("{header}\n\n{body}"),
        _ => body.to_string(),
    }
}

fn default_priority(kind: ChunkKind) -> i32 {
    match kind {
        ChunkKind::Function
        | ChunkKind::Class
        | ChunkKind::Interface
        | ChunkKind::Struct
        | ChunkKind::Trait
        | ChunkKind::Table => 100,
        ChunkKind::Impl | ChunkKind::Enum | ChunkKind::Heading => 80,
        ChunkKind::Module | ChunkKind::Block => 60,
        ChunkKind::Imports => 40,
    }
}

fn has_non_blank(lines: &[&str]) -> bool {
    lines.iter().any(|l| !l.trim().is_empty())
}

fn trim_blank_bounds(lines: &[&str], mut start: usize, mut end: usize) -> (usize, usize) {
    while start < end && lines[start].trim().is_empty() {
        start += 1;
    }
    while end > start && lines[end].trim().is_empty() {
        end -= 1;
    }
    (start, end)
}

fn extract_import_header(language: SourceLanguage, lines: &[&str]) -> Option<(usize, String)> {
    if matches!(
        language,
        SourceLanguage::Markdown | SourceLanguage::Sql | SourceLanguage::Generic
    ) {
        return None;
    }

    let mut last_import_idx: Option<usize> = None;
    let mut import_lines: Vec<&str> = Vec::new();
    let mut in_multiline_import = false;
    let mut in_block_comment = false;

    for (idx, &raw) in lines.iter().enumerate() {
        let trimmed = raw.trim();

        if in_block_comment {
            if trimmed.contains("*/") {
                in_block_comment = false;
            }
            continue;
        }

        if in_multiline_import {
            import_lines.push(raw);
            last_import_idx = Some(idx);
            let closes = match language {
                SourceLanguage::Go | SourceLanguage::Python => trimmed.contains(')'),
                SourceLanguage::Rust => trimmed.contains(';'),
                SourceLanguage::TypeScript | SourceLanguage::JavaScript => {
                    trimmed.contains("from ") || trimmed.ends_with(';')
                }
                _ => true,
            };
            if closes {
                in_multiline_import = false;
            }
            continue;
        }

        if trimmed.is_empty() {
            continue;
        }

        if trimmed.starts_with("/*") {
            if !trimmed.contains("*/") {
                in_block_comment = true;
            }
            continue;
        }

        if is_header_comment_or_directive(language, trimmed) {
            continue;
        }

        if is_import_line(language, trimmed) {
            import_lines.push(raw);
            last_import_idx = Some(idx);
            if starts_multiline_import(language, trimmed) {
                in_multiline_import = true;
            }
            continue;
        }

        break;
    }

    last_import_idx.map(|idx| (idx, import_lines.join("\n")))
}

fn is_header_comment_or_directive(language: SourceLanguage, trimmed: &str) -> bool {
    match language {
        SourceLanguage::Python => trimmed.starts_with('#'),
        SourceLanguage::Rust => {
            trimmed.starts_with("//") || trimmed.starts_with("#![")
        }
        SourceLanguage::TypeScript | SourceLanguage::JavaScript => {
            trimmed.starts_with("//")
                || trimmed == "'use strict';"
                || trimmed == "\"use strict\";"
                || trimmed == "'use client';"
                || trimmed == "\"use client\";"
        }
        SourceLanguage::Go | SourceLanguage::Kotlin => trimmed.starts_with("//"),
        _ => false,
    }
}

fn is_import_line(language: SourceLanguage, trimmed: &str) -> bool {
    match language {
        SourceLanguage::TypeScript | SourceLanguage::JavaScript => {
            trimmed.starts_with("import ") || trimmed.starts_with("import{")
        }
        SourceLanguage::Rust => {
            trimmed.starts_with("use ")
                || trimmed.starts_with("pub use ")
                || trimmed.starts_with("extern crate ")
        }
        SourceLanguage::Python => {
            trimmed.starts_with("import ") || trimmed.starts_with("from ")
        }
        SourceLanguage::Go => {
            trimmed.starts_with("package ") || trimmed.starts_with("import ")
        }
        SourceLanguage::Kotlin => {
            trimmed.starts_with("package ") || trimmed.starts_with("import ")
        }
        _ => false,
    }
}

fn starts_multiline_import(language: SourceLanguage, trimmed: &str) -> bool {
    match language {
        SourceLanguage::Go => trimmed.starts_with("import (") && !trimmed.contains(')'),
        SourceLanguage::Python => trimmed.contains('(') && !trimmed.contains(')'),
        SourceLanguage::Rust => !trimmed.ends_with(';'),
        SourceLanguage::TypeScript | SourceLanguage::JavaScript => {
            trimmed.contains('{') && !trimmed.contains('}')
        }
        _ => false,
    }
}

fn find_symbol_boundaries(
    language: SourceLanguage,
    lines: &[&str],
    scan_start: usize,
) -> Vec<SymbolBoundary> {
    let mut boundaries: Vec<SymbolBoundary> = Vec::new();
    let mut in_fenced_code = false;

    for (idx, &line) in lines.iter().enumerate().skip(scan_start) {
        if language == SourceLanguage::Markdown {
            let trimmed = line.trim_start();
            if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
                in_fenced_code = !in_fenced_code;
                continue;
            }
            if in_fenced_code {
                continue;
            }
        }

        if let Some((kind, symbol_name)) = detect_symbol_start(language, line) {
            let min_start = boundaries
                .last()
                .map(|b| b.start_idx + 1)
                .unwrap_or(scan_start);
            let start_idx = walk_back_attached_comments(language, lines, idx, min_start);
            boundaries.push(SymbolBoundary {
                start_idx,
                kind,
                symbol_name,
            });
        }
    }

    boundaries
}

fn walk_back_attached_comments(
    language: SourceLanguage,
    lines: &[&str],
    symbol_idx: usize,
    min_start: usize,
) -> usize {
    if language == SourceLanguage::Markdown || symbol_idx <= min_start {
        return symbol_idx;
    }

    let mut cur = symbol_idx;
    while cur > min_start {
        let prev = lines[cur - 1].trim();
        let attachable = match language {
            SourceLanguage::Rust => {
                prev.starts_with("///") || prev.starts_with("#[")
            }
            SourceLanguage::Python => prev.starts_with('@') || prev.starts_with('#'),
            SourceLanguage::TypeScript | SourceLanguage::JavaScript | SourceLanguage::Kotlin => {
                prev.starts_with("/**")
                    || prev.starts_with('*')
                    || prev.starts_with("*/")
                    || prev.starts_with("//")
                    || prev.starts_with('@')
            }
            SourceLanguage::Go => prev.starts_with("//"),
            SourceLanguage::Sql => prev.starts_with("--"),
            _ => false,
        };
        if attachable {
            cur -= 1;
        } else {
            break;
        }
    }
    cur
}

fn detect_symbol_start(language: SourceLanguage, line: &str) -> Option<(ChunkKind, String)> {
    let indent = line.len() - line.trim_start().len();
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }

    match language {
        SourceLanguage::TypeScript | SourceLanguage::JavaScript => {
            if indent > 2 {
                return None;
            }
            detect_ts_js_symbol(trimmed)
        }
        SourceLanguage::Rust => {
            if indent > 0 {
                return None;
            }
            detect_rust_symbol(trimmed)
        }
        SourceLanguage::Python => {
            if indent > 0 {
                return None;
            }
            detect_python_symbol(trimmed)
        }
        SourceLanguage::Go => {
            if indent > 0 {
                return None;
            }
            detect_go_symbol(trimmed)
        }
        SourceLanguage::Sql => detect_sql_symbol(trimmed),
        SourceLanguage::Kotlin => {
            if indent > 0 {
                return None;
            }
            detect_kotlin_symbol(trimmed)
        }
        SourceLanguage::Markdown => detect_markdown_heading(trimmed),
        SourceLanguage::Generic => None,
    }
}

fn detect_ts_js_symbol(trimmed: &str) -> Option<(ChunkKind, String)> {
    let is_exported = trimmed.starts_with("export ");
    let mut rest = trimmed;
    for prefix in [
        "export ",
        "default ",
        "declare ",
        "abstract ",
        "async ",
    ] {
        if let Some(stripped) = rest.strip_prefix(prefix) {
            rest = stripped.trim_start();
        }
    }

    if let Some(after) = rest.strip_prefix("function ") {
        let name = extract_ident(after)?;
        return Some((ChunkKind::Function, name));
    }
    if let Some(after) = rest.strip_prefix("class ") {
        let name = extract_ident(after)?;
        return Some((ChunkKind::Class, name));
    }
    if let Some(after) = rest.strip_prefix("interface ") {
        let name = extract_ident(after)?;
        return Some((ChunkKind::Interface, name));
    }
    if let Some(after) = rest.strip_prefix("type ") {
        let name = extract_ident(after)?;
        return Some((ChunkKind::Interface, name));
    }
    if let Some(after) = rest.strip_prefix("enum ") {
        let name = extract_ident(after)?;
        return Some((ChunkKind::Enum, name));
    }
    if is_exported {
        if let Some(after) = rest.strip_prefix("const ") {
            if after.contains("=>") {
                let name = extract_ident(after)?;
                return Some((ChunkKind::Function, name));
            }
        }
    }
    None
}

fn detect_rust_symbol(trimmed: &str) -> Option<(ChunkKind, String)> {
    let mut rest = trimmed;
    if let Some(after_pub) = rest.strip_prefix("pub") {
        if let Some(s) = after_pub.strip_prefix(' ') {
            rest = s.trim_start();
        } else if let Some(s) = after_pub.strip_prefix('(') {
            if let Some((_, after_paren)) = s.split_once(')') {
                rest = after_paren.trim_start();
            }
        }
    }
    for prefix in ["default ", "async ", "unsafe ", "const "] {
        if let Some(stripped) = rest.strip_prefix(prefix) {
            rest = stripped.trim_start();
        }
    }

    if let Some(after) = rest.strip_prefix("fn ") {
        return Some((ChunkKind::Function, extract_ident(after)?));
    }
    if let Some(after) = rest.strip_prefix("struct ") {
        return Some((ChunkKind::Struct, extract_ident(after)?));
    }
    if let Some(after) = rest.strip_prefix("enum ") {
        return Some((ChunkKind::Enum, extract_ident(after)?));
    }
    if let Some(after) = rest.strip_prefix("trait ") {
        return Some((ChunkKind::Trait, extract_ident(after)?));
    }
    if let Some(after) = rest.strip_prefix("mod ") {
        if !after.trim_end().ends_with(';') {
            return Some((ChunkKind::Module, extract_ident(after)?));
        }
    }
    if let Some(after) = rest.strip_prefix("impl") {
        if after.starts_with(' ') || after.starts_with('<') {
            let name = extract_impl_target(after).unwrap_or_else(|| "impl".to_string());
            return Some((ChunkKind::Impl, name));
        }
    }
    None
}

fn extract_impl_target(after_impl: &str) -> Option<String> {
    let header = after_impl.split('{').next().unwrap_or(after_impl).trim();
    if let Some((_, rhs)) = header.split_once(" for ") {
        return extract_ident(rhs.trim_start());
    }
    let mut rest = header;
    if rest.starts_with('<') {
        if let Some((_, after_generics)) = rest.split_once('>') {
            rest = after_generics.trim_start();
        }
    }
    extract_ident(rest)
}

fn detect_python_symbol(trimmed: &str) -> Option<(ChunkKind, String)> {
    let rest = trimmed.strip_prefix("async ").unwrap_or(trimmed);
    if let Some(after) = rest.strip_prefix("def ") {
        return Some((ChunkKind::Function, extract_ident(after)?));
    }
    if let Some(after) = rest.strip_prefix("class ") {
        return Some((ChunkKind::Class, extract_ident(after)?));
    }
    None
}

fn detect_go_symbol(trimmed: &str) -> Option<(ChunkKind, String)> {
    if let Some(after) = trimmed.strip_prefix("func ") {
        let rest = after.trim_start();
        if let Some(after_paren) = rest.strip_prefix('(') {
            let (_, method_part) = after_paren.split_once(')')?;
            return Some((ChunkKind::Function, extract_ident(method_part.trim_start())?));
        }
        return Some((ChunkKind::Function, extract_ident(rest)?));
    }
    if let Some(after) = trimmed.strip_prefix("type ") {
        let name = extract_ident(after)?;
        let kind = if after.contains(" interface") {
            ChunkKind::Interface
        } else {
            ChunkKind::Struct
        };
        return Some((kind, name));
    }
    None
}

fn detect_sql_symbol(trimmed: &str) -> Option<(ChunkKind, String)> {
    let upper = trimmed.to_ascii_uppercase();
    let tokens: Vec<&str> = trimmed.split_whitespace().collect();
    let upper_tokens: Vec<&str> = upper.split_whitespace().collect();
    if upper_tokens.len() < 3 {
        return None;
    }

    if upper_tokens[0] == "CREATE" {
        let mut i = 1usize;
        if upper_tokens.get(i..i + 2) == Some(&["OR", "REPLACE"]) {
            i += 2;
        }
        if matches!(upper_tokens.get(i).copied(), Some("TEMP" | "TEMPORARY")) {
            i += 1;
        }
        let kind = match upper_tokens.get(i).copied()? {
            "TABLE" | "VIEW" => ChunkKind::Table,
            "FUNCTION" | "PROCEDURE" => ChunkKind::Function,
            _ => return None,
        };
        i += 1;
        if upper_tokens.get(i..i + 3) == Some(&["IF", "NOT", "EXISTS"]) {
            i += 3;
        }
        let raw_name = tokens.get(i).copied()?;
        let cleaned = raw_name
            .trim_matches(|c: char| matches!(c, '"' | '`' | '[' | ']' | '(' | ';'))
            .split('(')
            .next()
            .unwrap_or(raw_name)
            .to_string();
        if cleaned.is_empty() {
            return None;
        }
        return Some((kind, cleaned));
    }

    if upper_tokens[0] == "ALTER" && upper_tokens[1] == "TABLE" {
        let raw_name = tokens.get(2).copied()?;
        let cleaned = raw_name
            .trim_matches(|c: char| matches!(c, '"' | '`' | '[' | ']' | ';'))
            .to_string();
        if !cleaned.is_empty() {
            return Some((ChunkKind::Table, cleaned));
        }
    }

    None
}

fn detect_kotlin_symbol(trimmed: &str) -> Option<(ChunkKind, String)> {
    let mut rest = trimmed;
    let modifiers = [
        "public ",
        "private ",
        "protected ",
        "internal ",
        "open ",
        "abstract ",
        "sealed ",
        "data ",
        "inline ",
        "suspend ",
        "override ",
        "enum ",
        "annotation ",
        "value ",
    ];
    let mut changed = true;
    while changed {
        changed = false;
        for m in modifiers {
            if let Some(stripped) = rest.strip_prefix(m) {
                rest = stripped.trim_start();
                changed = true;
            }
        }
    }

    if let Some(after) = rest.strip_prefix("fun ") {
        let after_generics = if after.starts_with('<') {
            after
                .split_once('>')
                .map(|(_, r)| r.trim_start())
                .unwrap_or(after)
        } else {
            after
        };
        return Some((ChunkKind::Function, extract_ident(after_generics)?));
    }
    if let Some(after) = rest.strip_prefix("class ") {
        return Some((ChunkKind::Class, extract_ident(after)?));
    }
    if let Some(after) = rest.strip_prefix("interface ") {
        return Some((ChunkKind::Interface, extract_ident(after)?));
    }
    if let Some(after) = rest.strip_prefix("object ") {
        return Some((ChunkKind::Class, extract_ident(after)?));
    }
    None
}

fn detect_markdown_heading(trimmed: &str) -> Option<(ChunkKind, String)> {
    let hashes = trimmed.bytes().take_while(|&b| b == b'#').count();
    if (1..=3).contains(&hashes) {
        let rest = trimmed[hashes..].trim();
        if !rest.is_empty() && trimmed.as_bytes().get(hashes) == Some(&b' ') {
            return Some((ChunkKind::Heading, rest.to_string()));
        }
    }
    None
}

fn extract_ident(s: &str) -> Option<String> {
    let ident: String = s
        .trim_start()
        .chars()
        .take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '$')
        .collect();
    if ident.is_empty() {
        None
    } else {
        Some(ident)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_languages_by_extension() {
        assert_eq!(detect_language("src/app.tsx"), SourceLanguage::TypeScript);
        assert_eq!(detect_language("scripts/build.mjs"), SourceLanguage::JavaScript);
        assert_eq!(detect_language("crates/oxed/src/lib.rs"), SourceLanguage::Rust);
        assert_eq!(detect_language("ml/train.py"), SourceLanguage::Python);
        assert_eq!(detect_language("cmd/server/main.go"), SourceLanguage::Go);
        assert_eq!(detect_language("migrations/001_init.sql"), SourceLanguage::Sql);
        assert_eq!(detect_language("app/MainActivity.kt"), SourceLanguage::Kotlin);
        assert_eq!(detect_language("docs/ARCHITECTURE.md"), SourceLanguage::Markdown);
        assert_eq!(detect_language("Makefile"), SourceLanguage::Generic);
    }

    #[test]
    fn chunks_typescript_with_import_preservation() {
        let src = r#"import { Logger } from './logger';
import {
  DbPool,
  QueryResult,
} from './db';

export interface UserRecord {
  id: string;
  email: string;
}

export class UserService {
  constructor(private readonly pool: DbPool) {}
}

export async function fetchUser(id: string): Promise<UserRecord> {
  return { id, email: 'a@b.com' };
}
"#;
        let chunks = chunk_source_file("src/users.ts", src, &ChunkOptions::default());
        assert_eq!(chunks.len(), 3);

        assert_eq!(chunks[0].kind, ChunkKind::Interface);
        assert_eq!(chunks[0].symbol_name.as_deref(), Some("UserRecord"));
        assert!(chunks[0].content.contains("import { Logger }"));
        assert_eq!(chunks[0].start_line, 7);

        assert_eq!(chunks[1].kind, ChunkKind::Class);
        assert_eq!(chunks[1].symbol_name.as_deref(), Some("UserService"));
        assert!(chunks[1].content.contains("import { Logger }"));

        assert_eq!(chunks[2].kind, ChunkKind::Function);
        assert_eq!(chunks[2].symbol_name.as_deref(), Some("fetchUser"));
        assert!(chunks[2].estimated_tokens > 0);
    }

    #[test]
    fn chunks_rust_python_go_sql_kotlin_and_markdown() {
        let rust_src = r#"use std::fmt;

/// A worker handle.
pub struct Worker {
    id: u32,
}

impl Worker {
    pub fn id(&self) -> u32 {
        self.id
    }
}

pub fn spawn_worker(id: u32) -> Worker {
    Worker { id }
}
"#;
        let rust_chunks = chunk_source_file("src/worker.rs", rust_src, &ChunkOptions::default());
        assert_eq!(rust_chunks.len(), 3);
        assert_eq!(rust_chunks[0].kind, ChunkKind::Struct);
        assert_eq!(rust_chunks[0].symbol_name.as_deref(), Some("Worker"));
        assert!(rust_chunks[0].content.contains("/// A worker handle."));
        assert_eq!(rust_chunks[1].kind, ChunkKind::Impl);
        assert_eq!(rust_chunks[1].symbol_name.as_deref(), Some("Worker"));
        assert_eq!(rust_chunks[2].kind, ChunkKind::Function);
        assert_eq!(rust_chunks[2].symbol_name.as_deref(), Some("spawn_worker"));

        let py_src = "import os\n\ndef load_env():\n    return os.environ\n\nclass Runner:\n    pass\n";
        let py_chunks = chunk_source_file("runner.py", py_src, &ChunkOptions::default());
        assert_eq!(py_chunks.len(), 2);
        assert_eq!(py_chunks[0].symbol_name.as_deref(), Some("load_env"));
        assert_eq!(py_chunks[1].symbol_name.as_deref(), Some("Runner"));

        let go_src = "package main\n\nimport \"fmt\"\n\ntype Server struct{}\n\nfunc (s *Server) Start() {\n    fmt.Println(\"ok\")\n}\n";
        let go_chunks = chunk_source_file("server.go", go_src, &ChunkOptions::default());
        assert_eq!(go_chunks.len(), 2);
        assert_eq!(go_chunks[0].kind, ChunkKind::Struct);
        assert_eq!(go_chunks[0].symbol_name.as_deref(), Some("Server"));
        assert_eq!(go_chunks[1].kind, ChunkKind::Function);
        assert_eq!(go_chunks[1].symbol_name.as_deref(), Some("Start"));

        let sql_src = "CREATE TABLE IF NOT EXISTS sessions (\n  id UUID PRIMARY KEY\n);\n\nCREATE OR REPLACE FUNCTION cleanup_sessions() RETURNS void AS $$ BEGIN END; $$ LANGUAGE plpgsql;\n";
        let sql_chunks = chunk_source_file("schema.sql", sql_src, &ChunkOptions::default());
        assert_eq!(sql_chunks.len(), 2);
        assert_eq!(sql_chunks[0].kind, ChunkKind::Table);
        assert_eq!(sql_chunks[0].symbol_name.as_deref(), Some("sessions"));
        assert_eq!(sql_chunks[1].kind, ChunkKind::Function);
        assert_eq!(sql_chunks[1].symbol_name.as_deref(), Some("cleanup_sessions"));

        let kt_src = "package com.oxe\n\ndata class Session(val id: String)\n\nsuspend fun syncAll() {}\n";
        let kt_chunks = chunk_source_file("Session.kt", kt_src, &ChunkOptions::default());
        assert_eq!(kt_chunks.len(), 2);
        assert_eq!(kt_chunks[0].kind, ChunkKind::Class);
        assert_eq!(kt_chunks[0].symbol_name.as_deref(), Some("Session"));
        assert_eq!(kt_chunks[1].kind, ChunkKind::Function);
        assert_eq!(kt_chunks[1].symbol_name.as_deref(), Some("syncAll"));

        let md_src = "# Title\nIntro text.\n```bash\n## not a heading\n```\n## Architecture\nDetails here.\n";
        let md_chunks = chunk_source_file("README.md", md_src, &ChunkOptions::default());
        assert_eq!(md_chunks.len(), 2);
        assert_eq!(md_chunks[0].kind, ChunkKind::Heading);
        assert_eq!(md_chunks[0].symbol_name.as_deref(), Some("Title"));
        assert_eq!(md_chunks[1].symbol_name.as_deref(), Some("Architecture"));
    }

    #[test]
    fn packs_highest_priority_chunks_within_budget_without_mid_chunk_split() {
        let make_chunk = |name: &str, tokens: usize, priority: i32| CodeChunk {
            path: format!("src/{name}.rs"),
            language: SourceLanguage::Rust,
            start_line: 1,
            end_line: 4,
            symbol_name: Some(name.to_string()),
            kind: ChunkKind::Function,
            content: "a".repeat(tokens * 4),
            estimated_tokens: tokens,
            priority,
        };

        let chunks = vec![
            make_chunk("low_small", 20, 10),
            make_chunk("high_fit", 60, 100),
            make_chunk("mid_too_big_for_remaining", 50, 80),
        ];

        // Budget = 90: packs high_fit (60), skips mid (50 > 30 remaining, NOT oversized),
        // then packs low_small (20 <= 30 remaining).
        let packed = pack_chunks_to_budget(chunks, 90);
        assert_eq!(packed.chunks.len(), 2);
        assert_eq!(packed.chunks[0].symbol_name.as_deref(), Some("high_fit"));
        assert_eq!(packed.chunks[1].symbol_name.as_deref(), Some("low_small"));
        assert_eq!(packed.total_tokens, 80);
        assert_eq!(packed.dropped_chunks, 1);
        assert_eq!(packed.truncated_chunks, 0);
    }

    #[test]
    fn truncates_oversized_chunk_safely_on_utf8_boundaries() {
        let oversized = CodeChunk {
            path: "src/huge.rs".to_string(),
            language: SourceLanguage::Rust,
            start_line: 10,
            end_line: 14,
            symbol_name: Some("huge_fn".to_string()),
            kind: ChunkKind::Function,
            content: "🚀".repeat(200),
            estimated_tokens: 50,
            priority: 100,
        };

        let packed = pack_chunks_to_budget(vec![oversized], 20);
        assert_eq!(packed.chunks.len(), 1);
        assert_eq!(packed.truncated_chunks, 1);
        assert!(packed.total_tokens <= 20);
        assert!(packed.chunks[0].content.is_char_boundary(packed.chunks[0].content.len()));
    }

    #[test]
    fn respects_preserve_imports_false_and_splits_oversized_symbols() {
        let mut body_lines = vec!["import { x } from './x';".to_string(), String::new(), "export function bigFn() {".to_string()];
        for i in 0..30 {
            body_lines.push(format!("  const value_{i} = 'some_repeated_payload_{i}';"));
        }
        body_lines.push("}".to_string());
        let src = body_lines.join("\n");

        let opts = ChunkOptions {
            max_chunk_tokens: 60,
            preserve_imports: false,
            overlap_lines: 2,
        };
        let chunks = chunk_source_file("src/big.ts", &src, &opts);
        assert!(chunks.len() > 2);
        assert_eq!(chunks[0].kind, ChunkKind::Imports);
        for sym_chunk in &chunks[1..] {
            assert_eq!(sym_chunk.kind, ChunkKind::Function);
            assert_eq!(sym_chunk.symbol_name.as_deref(), Some("bigFn"));
            assert!(!sym_chunk.content.contains("import { x }"));
        }
        // Verify overlap between consecutive split parts of bigFn.
        assert!(chunks[2].start_line <= chunks[1].end_line);
    }
}
