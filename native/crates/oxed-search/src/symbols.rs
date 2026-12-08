//! Parallel workspace symbol indexer (`oxed-search`) powered by `ignore` + `rayon`.
//! Extracts functions, classes, interfaces, types, structs, enums, traits, and SQL tables
//! across TypeScript, JavaScript, Rust, Python, Go, and SQL files in milliseconds.

use ignore::WalkBuilder;
use oxed_protocol::{WorkspaceSymbolEntry, WorkspaceSymbolsResult};
use rayon::prelude::*;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

const MAX_FILES_TO_INDEX: usize = 8_000;
const MAX_FILE_BYTES: u64 = 512 * 1024;
const DEFAULT_SYMBOL_LIMIT: usize = 200;

/// Indexes and filters code symbols across a workspace in parallel using `rayon`.
pub fn index_workspace_symbols(
    root: &str,
    query: Option<&str>,
    limit: Option<usize>,
) -> WorkspaceSymbolsResult {
    let started = Instant::now();
    let root_path = Path::new(root);
    if !root_path.exists() {
        return WorkspaceSymbolsResult {
            symbols: Vec::new(),
            files_scanned: 0,
            truncated: false,
            elapsed_ms: started.elapsed().as_millis() as u64,
            error: Some("Symbol root does not exist".to_string()),
        };
    }

    let cap = limit.unwrap_or(DEFAULT_SYMBOL_LIMIT).clamp(1, 2_000);
    let needle = query.unwrap_or("").trim().to_ascii_lowercase();

    let mut paths: Vec<(PathBuf, String)> = Vec::new();
    let walker = WalkBuilder::new(root_path).hidden(true).git_ignore(true).build();
    for entry in walker.flatten() {
        if paths.len() >= MAX_FILES_TO_INDEX {
            break;
        }
        if !entry.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
            continue;
        }
        let path = entry.path();
        if !is_supported_ext(path) {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if meta.len() == 0 || meta.len() > MAX_FILE_BYTES {
                continue;
            }
        }
        if let Ok(rel) = path.strip_prefix(root_path) {
            paths.push((path.to_path_buf(), rel.to_string_lossy().replace('\\', "/")));
        }
    }

    let files_scanned = paths.len();
    let mut all_symbols: Vec<WorkspaceSymbolEntry> = paths
        .par_iter()
        .flat_map_iter(|(abs, rel)| {
            let Ok(text) = fs::read_to_string(abs) else {
                return Vec::new();
            };
            extract_symbols_from_text(&text, rel, &needle)
        })
        .collect();

    all_symbols.sort_by(|a, b| {
        a.name
            .len()
            .cmp(&b.name.len())
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.path.cmp(&b.path))
    });

    let truncated = all_symbols.len() > cap;
    all_symbols.truncate(cap);

    WorkspaceSymbolsResult {
        symbols: all_symbols,
        files_scanned,
        truncated,
        elapsed_ms: started.elapsed().as_millis() as u64,
        error: None,
    }
}

fn is_supported_ext(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).unwrap_or(""),
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "rs" | "py" | "go" | "sql"
    )
}

fn extract_symbols_from_text(text: &str, rel_path: &str, needle: &str) -> Vec<WorkspaceSymbolEntry> {
    let mut out = Vec::new();
    for (idx, raw_line) in text.lines().enumerate() {
        let line = raw_line.trim_start();
        if line.is_empty() || line.starts_with("//") || line.starts_with('#') || line.starts_with('*') {
            continue;
        }
        if let Some((kind, name)) = parse_symbol_declaration(line) {
            if needle.is_empty() || name.to_ascii_lowercase().contains(needle) {
                out.push(WorkspaceSymbolEntry {
                    name: name.to_string(),
                    kind: kind.to_string(),
                    path: rel_path.to_string(),
                    line_number: idx + 1,
                });
            }
        }
    }
    out
}

fn parse_symbol_declaration(line: &str) -> Option<(&'static str, &str)> {
    // Strip common visibility/modifier prefixes
    let mut rest = line;
    for prefix in [
        "export default ",
        "export ",
        "pub(crate) ",
        "pub(super) ",
        "pub ",
        "async ",
        "declare ",
        "abstract ",
    ] {
        if let Some(stripped) = rest.strip_prefix(prefix) {
            rest = stripped;
        }
    }

    const PATTERNS: &[(&str, &str)] = &[
        ("function ", "function"),
        ("fn ", "function"),
        ("def ", "function"),
        ("func ", "function"),
        ("class ", "class"),
        ("interface ", "interface"),
        ("struct ", "struct"),
        ("enum ", "enum"),
        ("trait ", "trait"),
        ("type ", "type"),
    ];

    for (kw, kind) in PATTERNS {
        if let Some(after) = rest.strip_prefix(kw) {
            let ident = take_ident(after);
            if ident.len() >= 2 {
                return Some((kind, ident));
            }
        }
    }
    None
}

fn take_ident(s: &str) -> &str {
    let end = s
        .find(|c: char| !c.is_ascii_alphanumeric() && c != '_')
        .unwrap_or(s.len());
    &s[..end]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indexes_ts_and_rust_symbols_in_parallel() {
        let dir = std::env::temp_dir().join(format!("oxed-symbols-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(
            dir.join("src/engine.ts"),
            "export interface EngineConfig {}\nexport async function launchOxedEngine() {}\n",
        )
        .unwrap();
        fs::write(
            dir.join("src/core.rs"),
            "pub struct NativeRunner {}\npub fn start_oxed_runner() {}\n",
        )
        .unwrap();

        let all = index_workspace_symbols(dir.to_str().unwrap(), None, Some(50));
        assert!(all.error.is_none());
        assert_eq!(all.files_scanned, 2);
        assert!(all.symbols.iter().any(|s| s.name == "launchOxedEngine" && s.kind == "function"));
        assert!(all.symbols.iter().any(|s| s.name == "NativeRunner" && s.kind == "struct"));

        let filtered = index_workspace_symbols(dir.to_str().unwrap(), Some("oxed"), Some(50));
        assert_eq!(filtered.symbols.len(), 2);

        let _ = fs::remove_dir_all(&dir);
    }
}
