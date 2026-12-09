//! Multi-file refactoring planner (`oxed-patch`).
//!
//! Provides two deterministic, purely in-memory refactoring planners:
//! - [`plan_symbol_rename`]: word-boundary-safe identifier replacement across multiple files
//!   that skips line comments (`//`, `#`), block comments (`/* ... */`), and string literals
//!   (`'...'`, `"..."`, `` `...` ``).
//! - [`plan_file_move_imports`]: exact relative import/export specifier rewriting across TS/JS
//!   modules (`./`, `../`) when a file moves from `old_path` to `new_path`, updating both
//!   incoming references from other files and outgoing relative references in the moved file.

/// A planned textual edit for a single file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileEdit {
    /// Normalized relative path of the file being edited (post-move path for a moved file).
    pub path: String,
    /// Full updated content after applying all planned replacements.
    pub updated_content: String,
    /// Total number of replacements performed in this file.
    pub replacements: usize,
    /// Sorted, deduplicated 1-based line numbers modified in this file.
    pub changed_lines: Vec<usize>,
}

/// Result of planning a multi-file symbol rename via [`plan_symbol_rename`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenamePlan {
    /// Original identifier name.
    pub old_name: String,
    /// Replacement identifier name.
    pub new_name: String,
    /// Planned edits for files where at least one occurrence was replaced.
    pub edits: Vec<FileEdit>,
    /// Total number of occurrences replaced across all files.
    pub total_replacements: usize,
    /// Total number of files scanned.
    pub files_scanned: usize,
}

/// Describes a single relative module specifier rewrite triggered by a file move.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportRewrite {
    /// Normalized path of the file containing the rewritten import (post-move path for the moved file).
    pub file_path: String,
    /// 1-based line number of the rewritten module specifier.
    pub line: usize,
    /// Original module specifier (without enclosing quotes).
    pub old_specifier: String,
    /// Rewritten module specifier (without enclosing quotes).
    pub new_specifier: String,
}

/// Result of planning relative TS/JS import path rewrites when moving a file via
/// [`plan_file_move_imports`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileMoveImportPlan {
    /// Normalized original path of the moved file.
    pub old_path: String,
    /// Normalized destination path of the moved file.
    pub new_path: String,
    /// Individual import specifier rewrites across all affected files.
    pub rewrites: Vec<ImportRewrite>,
    /// Planned file edits for every file that had at least one specifier rewritten.
    pub edits: Vec<FileEdit>,
}

/// Plans a word-boundary-safe symbol rename across an iterator of `(path, content)` pairs.
///
/// Identifiers inside line comments (`//`, `#`), block comments (`/* ... */`), and string
/// literals (`'...'`, `"..."`, `` `...` ``) are preserved untouched.
pub fn plan_symbol_rename<P, C, I>(
    files: I,
    old_name: &str,
    new_name: &str,
) -> Result<RenamePlan, String>
where
    P: AsRef<str>,
    C: AsRef<str>,
    I: IntoIterator<Item = (P, C)>,
{
    validate_identifier(old_name, "old_name")?;
    validate_identifier(new_name, "new_name")?;

    let mut edits = Vec::new();
    let mut total_replacements = 0usize;
    let mut files_scanned = 0usize;

    if old_name == new_name {
        for _ in files {
            files_scanned += 1;
        }
        return Ok(RenamePlan {
            old_name: old_name.to_string(),
            new_name: new_name.to_string(),
            edits,
            total_replacements: 0,
            files_scanned,
        });
    }

    for (path, content) in files {
        files_scanned += 1;
        let source = content.as_ref();
        let (updated_content, replacements, changed_lines) =
            replace_symbol_in_source(source, old_name, new_name);
        if replacements > 0 {
            total_replacements += replacements;
            edits.push(FileEdit {
                path: normalize_rel_path(path.as_ref()),
                updated_content,
                replacements,
                changed_lines,
            });
        }
    }

    Ok(RenamePlan {
        old_name: old_name.to_string(),
        new_name: new_name.to_string(),
        edits,
        total_replacements,
        files_scanned,
    })
}

/// Performs word-boundary-safe identifier replacement on a single source string, skipping
/// line comments (`//`, `#`), block comments (`/* ... */`), and string literals
/// (`'...'`, `"..."`, `` `...` ``).
///
/// Returns `(updated_source, replacement_count, changed_lines)`.
pub fn replace_symbol_in_source(
    source: &str,
    old_name: &str,
    new_name: &str,
) -> (String, usize, Vec<usize>) {
    if old_name.is_empty() || old_name == new_name {
        return (source.to_string(), 0, Vec::new());
    }

    let bytes = source.as_bytes();
    let len = bytes.len();
    let mut out = String::with_capacity(len);
    let mut replacements = 0usize;
    let mut changed_lines = Vec::new();
    let mut line = 1usize;
    let mut i = 0usize;

    while i < len {
        let b = bytes[i];

        // Line comment: `// ...`
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
            let start = i;
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            out.push_str(&source[start..i]);
            continue;
        }

        // Line comment: `# ...`
        if b == b'#' {
            let start = i;
            i += 1;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            out.push_str(&source[start..i]);
            continue;
        }

        // Block comment: `/* ... */`
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            let start = i;
            i += 2;
            while i < len {
                if bytes[i] == b'\n' {
                    line += 1;
                    i += 1;
                } else if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    i += 2;
                    break;
                } else {
                    i += 1;
                }
            }
            out.push_str(&source[start..i]);
            continue;
        }

        // Single-quoted or double-quoted string literal (`'...'`, `"..."`)
        if b == b'\'' || b == b'"' {
            let quote = b;
            let start = i;
            i += 1;
            while i < len {
                let cur = bytes[i];
                if cur == b'\\' && i + 1 < len {
                    if bytes[i + 1] == b'\n' {
                        line += 1;
                    }
                    i += 2;
                    continue;
                }
                if cur == b'\n' {
                    // Stop at unescaped newline to prevent runaway on stray apostrophes.
                    break;
                }
                i += 1;
                if cur == quote {
                    break;
                }
            }
            out.push_str(&source[start..i]);
            continue;
        }

        // Backtick template literal (`` `...` ``), may span multiple lines.
        if b == b'`' {
            let start = i;
            i += 1;
            while i < len {
                let cur = bytes[i];
                if cur == b'\\' && i + 1 < len {
                    if bytes[i + 1] == b'\n' {
                        line += 1;
                    }
                    i += 2;
                    continue;
                }
                if cur == b'\n' {
                    line += 1;
                }
                i += 1;
                if cur == b'`' {
                    break;
                }
            }
            out.push_str(&source[start..i]);
            continue;
        }

        // Identifier token (maximal run of identifier characters -> guaranteed word boundaries).
        if let Some(ch) = source[i..].chars().next() {
            if is_ident_char(ch) {
                let start = i;
                i += ch.len_utf8();
                while i < len {
                    if let Some(next_ch) = source[i..].chars().next() {
                        if is_ident_char(next_ch) {
                            i += next_ch.len_utf8();
                            continue;
                        }
                    }
                    break;
                }
                let ident = &source[start..i];
                if ident == old_name {
                    out.push_str(new_name);
                    replacements += 1;
                    if changed_lines.last().copied() != Some(line) {
                        changed_lines.push(line);
                    }
                } else {
                    out.push_str(ident);
                }
                continue;
            }

            if ch == '\n' {
                line += 1;
            }
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    (out, replacements, changed_lines)
}

/// Plans relative TS/JS import path rewrites when a module moves from `old_path` to `new_path`.
///
/// Updates:
/// - **Incoming imports** in other files whose relative specifier (`./`, `../`) resolves to
///   `old_path` (supporting extensionless imports, exact extensions, `.js`/`.mjs`/`.cjs`
///   ESM mappings to `.ts`/`.mts`/`.cts`, and directory `index.*` imports).
/// - **Outgoing relative imports** inside the moved file itself so they continue resolving to
///   their original targets from `new_path`.
pub fn plan_file_move_imports<P, C, I>(
    files: I,
    old_path: &str,
    new_path: &str,
) -> Result<FileMoveImportPlan, String>
where
    P: AsRef<str>,
    C: AsRef<str>,
    I: IntoIterator<Item = (P, C)>,
{
    let norm_old = normalize_rel_path(old_path);
    let norm_new = normalize_rel_path(new_path);

    if norm_old.is_empty() {
        return Err("old_path must not be empty".to_string());
    }
    if norm_new.is_empty() {
        return Err("new_path must not be empty".to_string());
    }

    if norm_old == norm_new {
        return Ok(FileMoveImportPlan {
            old_path: norm_old,
            new_path: norm_new,
            rewrites: Vec::new(),
            edits: Vec::new(),
        });
    }

    let mut rewrites = Vec::new();
    let mut edits = Vec::new();

    for (raw_path, raw_content) in files {
        let file_path = normalize_rel_path(raw_path.as_ref());
        let source = raw_content.as_ref();
        let is_moved_file = file_path == norm_old;
        let output_file_path = if is_moved_file {
            norm_new.clone()
        } else {
            file_path.clone()
        };

        let spans = find_ts_js_relative_import_spans(source);
        if spans.is_empty() {
            continue;
        }

        let mut planned_replacements: Vec<(usize, usize, usize, String, String)> = Vec::new();
        for span in spans {
            let old_spec = &source[span.start..span.end];
            let maybe_new = if is_moved_file {
                rewrite_outgoing_specifier(&norm_old, &norm_new, old_spec)
            } else {
                rewrite_incoming_specifier(&file_path, &norm_old, &norm_new, old_spec)
            };

            if let Some(new_spec) = maybe_new {
                if new_spec != old_spec {
                    planned_replacements.push((
                        span.start,
                        span.end,
                        span.line,
                        old_spec.to_string(),
                        new_spec,
                    ));
                }
            }
        }

        if planned_replacements.is_empty() {
            continue;
        }

        let mut updated = String::with_capacity(source.len());
        let mut cursor = 0usize;
        let mut changed_lines = Vec::new();

        for (start, end, line, old_spec, new_spec) in &planned_replacements {
            updated.push_str(&source[cursor..*start]);
            updated.push_str(new_spec);
            cursor = *end;

            if changed_lines.last().copied() != Some(*line) {
                changed_lines.push(*line);
            }
            rewrites.push(ImportRewrite {
                file_path: output_file_path.clone(),
                line: *line,
                old_specifier: old_spec.clone(),
                new_specifier: new_spec.clone(),
            });
        }
        updated.push_str(&source[cursor..]);

        edits.push(FileEdit {
            path: output_file_path,
            updated_content: updated,
            replacements: planned_replacements.len(),
            changed_lines,
        });
    }

    Ok(FileMoveImportPlan {
        old_path: norm_old,
        new_path: norm_new,
        rewrites,
        edits,
    })
}

const TS_JS_EXTENSIONS: &[&str] = &[
    ".tsx", ".ts", ".mts", ".cts", ".jsx", ".js", ".mjs", ".cjs",
];

#[derive(Debug, Clone, Copy)]
struct SpecifierSpan {
    /// Byte start offset of the specifier content (inside quotes).
    start: usize,
    /// Byte end offset of the specifier content (inside quotes).
    end: usize,
    /// 1-based line number of the specifier.
    line: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ExpectImportSpec {
    None,
    /// Just saw `from` or `import` (not after `.`).
    AfterFrom,
    AfterImport,
    /// Just saw `import` or `require` (not after `.`), waiting for `(`.
    AfterCallKeyword,
    /// Inside `import(` or `require(`, waiting for string literal.
    InCallArgs,
}

/// Scans TS/JS source code and returns byte spans of all relative module specifiers
/// (`./...`, `../...`, `.`, `..`) inside `import`/`export ... from`, side-effect `import`,
/// dynamic `import(...)`, and `require(...)`, while skipping comments and unrelated strings.
fn find_ts_js_relative_import_spans(source: &str) -> Vec<SpecifierSpan> {
    let bytes = source.as_bytes();
    let len = bytes.len();
    let mut spans = Vec::new();
    let mut i = 0usize;
    let mut line = 1usize;
    let mut prev_was_dot = false;
    let mut state = ExpectImportSpec::None;

    while i < len {
        let b = bytes[i];

        // Whitespace
        if b.is_ascii_whitespace() {
            if b == b'\n' {
                line += 1;
            }
            i += 1;
            continue;
        }

        // Line comment `//`
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'/' {
            i += 2;
            while i < len && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }

        // Block comment `/* ... */`
        if b == b'/' && i + 1 < len && bytes[i + 1] == b'*' {
            i += 2;
            while i < len {
                if bytes[i] == b'\n' {
                    line += 1;
                    i += 1;
                } else if bytes[i] == b'*' && i + 1 < len && bytes[i + 1] == b'/' {
                    i += 2;
                    break;
                } else {
                    i += 1;
                }
            }
            continue;
        }

        // Single or double quoted string literal
        if b == b'\'' || b == b'"' {
            let quote = b;
            let spec_line = line;
            let content_start = i + 1;
            i += 1;
            let mut closed = false;
            while i < len {
                let cur = bytes[i];
                if cur == b'\\' && i + 1 < len {
                    if bytes[i + 1] == b'\n' {
                        line += 1;
                    }
                    i += 2;
                    continue;
                }
                if cur == b'\n' {
                    break;
                }
                if cur == quote {
                    closed = true;
                    break;
                }
                i += 1;
            }
            let content_end = i;
            if closed {
                i += 1;
                let accepts_spec = matches!(
                    state,
                    ExpectImportSpec::AfterFrom
                        | ExpectImportSpec::AfterImport
                        | ExpectImportSpec::InCallArgs
                );
                if accepts_spec {
                    let spec = &source[content_start..content_end];
                    if is_relative_specifier(spec) {
                        spans.push(SpecifierSpan {
                            start: content_start,
                            end: content_end,
                            line: spec_line,
                        });
                    }
                }
            }
            state = ExpectImportSpec::None;
            prev_was_dot = false;
            continue;
        }

        // Backtick template literal (skip completely)
        if b == b'`' {
            i += 1;
            while i < len {
                let cur = bytes[i];
                if cur == b'\\' && i + 1 < len {
                    if bytes[i + 1] == b'\n' {
                        line += 1;
                    }
                    i += 2;
                    continue;
                }
                if cur == b'\n' {
                    line += 1;
                }
                i += 1;
                if cur == b'`' {
                    break;
                }
            }
            state = ExpectImportSpec::None;
            prev_was_dot = false;
            continue;
        }

        // Opening paren after `import` or `require`
        if b == b'(' {
            if matches!(
                state,
                ExpectImportSpec::AfterImport | ExpectImportSpec::AfterCallKeyword
            ) {
                state = ExpectImportSpec::InCallArgs;
            } else {
                state = ExpectImportSpec::None;
            }
            prev_was_dot = false;
            i += 1;
            continue;
        }

        // Dot (member access prevents matching `obj.from`, `obj.import`, `obj.require`)
        if b == b'.' {
            prev_was_dot = true;
            state = ExpectImportSpec::None;
            i += 1;
            continue;
        }

        // Identifier / keyword
        if let Some(ch) = source[i..].chars().next() {
            if is_ident_char(ch) {
                let start = i;
                i += ch.len_utf8();
                while i < len {
                    if let Some(next_ch) = source[i..].chars().next() {
                        if is_ident_char(next_ch) {
                            i += next_ch.len_utf8();
                            continue;
                        }
                    }
                    break;
                }
                let word = &source[start..i];
                if !prev_was_dot {
                    state = match word {
                        "from" => ExpectImportSpec::AfterFrom,
                        "import" => ExpectImportSpec::AfterImport,
                        "require" => ExpectImportSpec::AfterCallKeyword,
                        _ => ExpectImportSpec::None,
                    };
                } else {
                    state = ExpectImportSpec::None;
                }
                prev_was_dot = false;
                continue;
            }

            state = ExpectImportSpec::None;
            prev_was_dot = false;
            i += ch.len_utf8();
        } else {
            break;
        }
    }

    spans
}

fn rewrite_incoming_specifier(
    importer_path: &str,
    old_path: &str,
    new_path: &str,
    specifier: &str,
) -> Option<String> {
    let resolved = resolve_relative_path(importer_path, specifier);
    let (old_stem, _) = strip_ts_js_ext(old_path);
    let (new_stem, _) = strip_ts_js_ext(new_path);

    // 1. Exact path match (e.g. `./math.ts` -> `./calc/math.ts`)
    if resolved == old_path {
        return Some(compute_relative_specifier(importer_path, new_path));
    }

    // 2. Extensionless match (e.g. `./math` for `math.ts`)
    if resolved == old_stem {
        return Some(compute_relative_specifier(importer_path, new_stem));
    }

    // 3. Explicit JS/TS extension mapping (e.g. `./math.js` referencing `math.ts` under NodeNext)
    let (res_stem, res_ext) = strip_ts_js_ext(&resolved);
    if let Some(spec_ext) = res_ext {
        if res_stem == old_stem {
            let target = format!("{new_stem}{spec_ext}");
            return Some(compute_relative_specifier(importer_path, &target));
        }
    }

    // 4. Directory index import (e.g. `./utils` referencing `src/utils/index.ts`)
    if is_index_module(old_stem) {
        let old_dir = parent_dir(old_path);
        if resolved == old_dir {
            let target = if is_index_module(new_stem) {
                parent_dir(new_path)
            } else {
                new_stem.to_string()
            };
            return Some(compute_relative_specifier(importer_path, &target));
        }
    }

    None
}

fn rewrite_outgoing_specifier(
    old_path: &str,
    new_path: &str,
    specifier: &str,
) -> Option<String> {
    // Handle rare self-import inside the moved file first.
    if let Some(self_rewritten) = rewrite_incoming_specifier(old_path, old_path, new_path, specifier)
    {
        // Recompute from `new_path` to itself.
        let resolved_self = resolve_relative_path(old_path, &self_rewritten);
        return Some(compute_relative_specifier(new_path, &resolved_self));
    }

    let target = resolve_relative_path(old_path, specifier);
    let rewritten = compute_relative_specifier(new_path, &target);
    if rewritten == specifier {
        None
    } else {
        Some(rewritten)
    }
}

fn is_relative_specifier(spec: &str) -> bool {
    spec == "." || spec == ".." || spec.starts_with("./") || spec.starts_with("../")
}

fn strip_ts_js_ext(path: &str) -> (&str, Option<&str>) {
    for ext in TS_JS_EXTENSIONS {
        if let Some(stem) = path.strip_suffix(ext) {
            return (stem, Some(*ext));
        }
    }
    (path, None)
}

fn is_index_module(stem: &str) -> bool {
    stem == "index" || stem.ends_with("/index")
}

fn parent_dir(path: &str) -> String {
    match path.rfind('/') {
        Some(idx) => path[..idx].to_string(),
        None => String::new(),
    }
}

fn normalize_rel_path(path: &str) -> String {
    let replaced = path.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for seg in replaced.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            if let Some(last) = parts.last() {
                if *last != ".." {
                    parts.pop();
                    continue;
                }
            }
            parts.push("..");
        } else {
            parts.push(seg);
        }
    }
    parts.join("/")
}

fn resolve_relative_path(from_file: &str, specifier: &str) -> String {
    let dir = parent_dir(from_file);
    let combined = if dir.is_empty() {
        specifier.to_string()
    } else {
        format!("{dir}/{specifier}")
    };
    normalize_rel_path(&combined)
}

fn compute_relative_specifier(from_file: &str, target_path: &str) -> String {
    let from_dir = parent_dir(from_file);
    let from_segs: Vec<&str> = if from_dir.is_empty() {
        Vec::new()
    } else {
        from_dir.split('/').collect()
    };
    let target_segs: Vec<&str> = if target_path.is_empty() {
        Vec::new()
    } else {
        target_path.split('/').collect()
    };

    let mut common = 0usize;
    while common < from_segs.len()
        && common < target_segs.len()
        && from_segs[common] == target_segs[common]
    {
        common += 1;
    }

    let mut rel_parts: Vec<&str> = Vec::new();
    for _ in common..from_segs.len() {
        rel_parts.push("..");
    }
    for seg in &target_segs[common..] {
        rel_parts.push(*seg);
    }

    if rel_parts.is_empty() {
        return ".".to_string();
    }

    let joined = rel_parts.join("/");
    if joined == ".." || joined.starts_with("../") {
        joined
    } else {
        format!("./{joined}")
    }
}

fn validate_identifier(name: &str, label: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err(format!("{label} must not be empty"));
    }
    let mut chars = name.chars();
    if let Some(first) = chars.next() {
        if !(first.is_alphabetic() || first == '_' || first == '$') {
            return Err(format!(
                "{label} '{name}' must start with a letter, '_', or '$'"
            ));
        }
    }
    if !name.chars().all(is_ident_char) {
        return Err(format!(
            "{label} '{name}' contains invalid identifier characters"
        ));
    }
    Ok(())
}

fn is_ident_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '$'
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn symbol_rename_respects_word_boundaries_and_skips_comments_and_strings() {
        let ts_code = concat!(
            "// oldName in line comment\n",
            "# oldName in hash comment\n",
            "/* block comment with oldName\n",
            "   spanning lines oldName */\n",
            "const a = \"oldName\";\n",
            "const b = 'oldName';\n",
            "const c = `oldName\n",
            "oldName`;\n",
            "const oldNameExtended = oldName + my_oldName + obj.oldName();\n",
            "function call() { return oldName; }\n",
        );

        let plan = plan_symbol_rename(
            vec![("src/app.ts", ts_code)],
            "oldName",
            "newName",
        )
        .expect("rename plan should succeed");

        assert_eq!(plan.files_scanned, 1);
        assert_eq!(plan.total_replacements, 3);
        assert_eq!(plan.edits.len(), 1);

        let edit = &plan.edits[0];
        assert_eq!(edit.path, "src/app.ts");
        assert_eq!(edit.replacements, 3);
        assert_eq!(edit.changed_lines, vec![9, 10]);

        let expected = concat!(
            "// oldName in line comment\n",
            "# oldName in hash comment\n",
            "/* block comment with oldName\n",
            "   spanning lines oldName */\n",
            "const a = \"oldName\";\n",
            "const b = 'oldName';\n",
            "const c = `oldName\n",
            "oldName`;\n",
            "const oldNameExtended = newName + my_oldName + obj.newName();\n",
            "function call() { return newName; }\n",
        );
        assert_eq!(edit.updated_content, expected);
    }

    #[test]
    fn symbol_rename_handles_escaped_quotes_in_strings() {
        let code = "const s = \"escaped \\\"oldName\\\" quote\";\nlet v = oldName;\n";
        let plan = plan_symbol_rename([("a.js", code)], "oldName", "renamed").unwrap();
        assert_eq!(plan.total_replacements, 1);
        assert_eq!(
            plan.edits[0].updated_content,
            "const s = \"escaped \\\"oldName\\\" quote\";\nlet v = renamed;\n"
        );
    }

    #[test]
    fn symbol_rename_multi_file_skips_untouched_files() {
        let files = vec![
            ("src/a.ts", "export const foo = 1;\n"),
            ("src/b.ts", "export const bar = 2;\n"),
            ("src/c.ts", "import { foo } from './a';\nconsole.log(foo);\n"),
        ];
        let plan = plan_symbol_rename(files, "foo", "baz").unwrap();
        assert_eq!(plan.files_scanned, 3);
        assert_eq!(plan.edits.len(), 2);
        assert_eq!(plan.total_replacements, 3);
        assert_eq!(plan.edits[0].path, "src/a.ts");
        assert_eq!(plan.edits[1].path, "src/c.ts");
    }

    #[test]
    fn symbol_rename_rejects_invalid_identifiers() {
        assert!(plan_symbol_rename([("a.ts", "const a = 1;")], "", "b").is_err());
        assert!(plan_symbol_rename([("a.ts", "const a = 1;")], "1bad", "b").is_err());
        assert!(plan_symbol_rename([("a.ts", "const a = 1;")], "a", "bad-name").is_err());
    }

    #[test]
    fn file_move_rewrites_incoming_and_outgoing_relative_imports() {
        let files = vec![
            (
                "src/app.ts",
                concat!(
                    "import { add } from './utils/math';\n",
                    "import { sub } from './utils/math.js';\n",
                    "import React from 'react';\n",
                    "// import { fake } from './utils/math';\n",
                ),
            ),
            (
                "src/utils/index.ts",
                "export { add } from './math';\n",
            ),
            (
                "src/utils/math.ts",
                concat!(
                    "import { log } from './logger';\n",
                    "import { cfg } from '../config';\n",
                    "const lazy = () => import('./extra');\n",
                    "const cjs = require('../legacy/mod');\n",
                    "export const add = (a: number, b: number) => a + b;\n",
                ),
            ),
        ];

        let plan = plan_file_move_imports(files, "src/utils/math.ts", "src/core/calc/math.ts")
            .expect("move plan should succeed");

        assert_eq!(plan.old_path, "src/utils/math.ts");
        assert_eq!(plan.new_path, "src/core/calc/math.ts");
        assert_eq!(plan.edits.len(), 3);
        assert_eq!(plan.rewrites.len(), 7);

        let app_edit = plan.edits.iter().find(|e| e.path == "src/app.ts").unwrap();
        assert_eq!(
            app_edit.updated_content,
            concat!(
                "import { add } from './core/calc/math';\n",
                "import { sub } from './core/calc/math.js';\n",
                "import React from 'react';\n",
                "// import { fake } from './utils/math';\n",
            )
        );
        assert_eq!(app_edit.changed_lines, vec![1, 2]);

        let barrel_edit = plan
            .edits
            .iter()
            .find(|e| e.path == "src/utils/index.ts")
            .unwrap();
        assert_eq!(
            barrel_edit.updated_content,
            "export { add } from '../core/calc/math';\n"
        );

        let moved_edit = plan
            .edits
            .iter()
            .find(|e| e.path == "src/core/calc/math.ts")
            .unwrap();
        assert_eq!(
            moved_edit.updated_content,
            concat!(
                "import { log } from '../../utils/logger';\n",
                "import { cfg } from '../../config';\n",
                "const lazy = () => import('../../utils/extra');\n",
                "const cjs = require('../../legacy/mod');\n",
                "export const add = (a: number, b: number) => a + b;\n",
            )
        );
        assert_eq!(moved_edit.changed_lines, vec![1, 2, 3, 4]);
    }

    #[test]
    fn file_move_handles_directory_index_and_side_effect_imports() {
        let files = vec![
            (
                "src/main.ts",
                concat!(
                    "import './theme';\n",
                    "import { colors } from './theme';\n",
                ),
            ),
            (
                "src/theme/index.ts",
                "export const colors = {};\n",
            ),
        ];

        let plan = plan_file_move_imports(files, "src/theme/index.ts", "src/ui/theme/index.ts")
            .expect("move plan should succeed");

        assert_eq!(plan.edits.len(), 1);
        assert_eq!(
            plan.edits[0].updated_content,
            concat!(
                "import './ui/theme';\n",
                "import { colors } from './ui/theme';\n",
            )
        );
    }

    #[test]
    fn file_move_same_path_is_noop() {
        let plan = plan_file_move_imports(
            [("src/a.ts", "import { b } from './b';")],
            "src/a.ts",
            "./src\\a.ts",
        )
        .unwrap();
        assert!(plan.edits.is_empty());
        assert!(plan.rewrites.is_empty());
    }
}
