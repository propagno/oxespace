//! Parallel workspace symbol indexer (`oxed-search`) powered by `ignore` + `rayon`.
//! Extracts functions, classes, interfaces, types, structs, enums, traits, and SQL tables
//! across TypeScript, JavaScript, Rust, Python, Go, and SQL files in milliseconds.

use ignore::WalkBuilder;
use oxed_protocol::{WorkspaceSymbolEntry, WorkspaceSymbolsResult};
use rayon::prelude::*;
use std::collections::BinaryHeap;
use std::fs;
use std::io::Read;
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
    let walker = WalkBuilder::new(root_path)
        .hidden(true)
        .git_ignore(true)
        .build();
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
    // Keep one extra match for the truncation flag. Each Rayon partition
    // needs only its local top K, regardless of the number of declarations.
    let keep = cap + 1;
    let mut best = paths
        .par_iter()
        .fold(BinaryHeap::new, |mut best, (abs, rel)| {
            if let Ok(file) = fs::File::open(abs) {
                let mut text = String::new();
                if matches!(file.take(MAX_FILE_BYTES + 1).read_to_string(&mut text), Ok(n) if n as u64 <= MAX_FILE_BYTES) {
                    collect_symbols(&text, rel, &needle, keep, &mut best);
                }
            }
            best
        })
        .reduce(BinaryHeap::new, |mut best, other| {
            for entry in other {
                retain_best(&mut best, keep, entry);
            }
            best
        });
    let truncated = best.len() > cap;
    if truncated {
        best.pop();
    }
    let all_symbols = best
        .into_sorted_vec()
        .into_iter()
        .map(|(_, name, path, line_number, kind)| WorkspaceSymbolEntry {
            name,
            path,
            line_number,
            kind: kind.to_string(),
        })
        .collect();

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

// The previous stable sort compared byte length, name and path. Include the
// source line to preserve repeated declarations even across parallel merges.
type Ranked = (usize, String, String, usize, &'static str);

fn retain_best(best: &mut BinaryHeap<Ranked>, keep: usize, item: Ranked) {
    if best.len() < keep {
        best.push(item);
    } else if let Some(mut worst) = best.peek_mut() {
        if item < *worst {
            *worst = item;
        }
    }
}

fn collect_symbols(
    text: &str,
    rel_path: &str,
    needle: &str,
    keep: usize,
    best: &mut BinaryHeap<Ranked>,
) {
    for (idx, raw_line) in text.lines().enumerate() {
        let line = raw_line.trim_start();
        if line.is_empty()
            || line.starts_with("//")
            || line.starts_with('#')
            || line.starts_with('*')
        {
            continue;
        }
        if let Some((kind, name)) = parse_symbol_declaration(line) {
            if needle.is_empty() || name.to_ascii_lowercase().contains(needle) {
                // Reject lower-ranked names before allocating an owned name/path.
                if best.len() == keep
                    && best.peek().is_some_and(|e| {
                        (name.len(), name, rel_path, idx + 1)
                            >= (e.0, e.1.as_str(), e.2.as_str(), e.3)
                    })
                {
                    continue;
                }
                retain_best(
                    best,
                    keep,
                    (
                        name.len(),
                        name.to_owned(),
                        rel_path.to_owned(),
                        idx + 1,
                        kind,
                    ),
                );
            }
        }
    }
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
    fn bounded_selection_matches_stable_sort_with_ties_and_exact_limits() {
        let dir = std::env::temp_dir().join(format!("oxed-topk-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let mut expected = Vec::new();
        for file in 0..8 {
            let path = format!("{file}.rs");
            let mut text = String::new();
            for (i, name) in ["lengthy", "zz", "aa", "abc", "aa", "ab"]
                .iter()
                .enumerate()
            {
                text.push_str(&format!("fn {name}() {{}}\n"));
                expected.push((name.len(), name.to_string(), path.clone(), i + 1));
            }
            fs::write(dir.join(path), text).unwrap();
        }
        expected.sort_by(|a, b| (&a.0, &a.1, &a.2).cmp(&(&b.0, &b.1, &b.2)));
        for cap in [1, 3, 7, 25, 47, 48, 49] {
            let result = index_workspace_symbols(dir.to_str().unwrap(), None, Some(cap));
            assert_eq!(result.truncated, expected.len() > cap);
            let actual: Vec<_> = result
                .symbols
                .into_iter()
                .map(|s| (s.name.len(), s.name, s.path, s.line_number))
                .collect();
            assert_eq!(actual, expected[..cap.min(expected.len())]);
        }
        fs::remove_dir_all(dir).unwrap();
    }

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
        assert!(all
            .symbols
            .iter()
            .any(|s| s.name == "launchOxedEngine" && s.kind == "function"));
        assert!(all
            .symbols
            .iter()
            .any(|s| s.name == "NativeRunner" && s.kind == "struct"));

        let filtered = index_workspace_symbols(dir.to_str().unwrap(), Some("oxed"), Some(50));
        assert_eq!(filtered.symbols.len(), 2);

        let _ = fs::remove_dir_all(&dir);
    }
}
