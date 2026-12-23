//! Zero-spawn Find-in-Files and gitignore-aware file listing using ripgrep's own crates (`ignore` + `grep-regex` + `grep-searcher`).

use grep_regex::RegexMatcherBuilder;
use grep_searcher::sinks::UTF8;
use grep_searcher::{BinaryDetection, SearcherBuilder};
use ignore::overrides::OverrideBuilder;
use ignore::WalkBuilder;
use oxed_protocol::{
    SearchFileResultEntry, SearchFilesListResult, SearchMatchEntry, SearchSubmatchEntry,
    SearchWorkspaceResult,
};
use std::path::Path;
use std::time::Instant;

const MAX_FILES: usize = 500;
const MAX_MATCHES_PER_FILE: usize = 200;
const MAX_TOTAL_MATCHES: usize = 5_000;
const MAX_LINE_LENGTH: usize = 1_000;
const MAX_FILE_LIST: usize = 10_000;

fn normalize_rel(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let s = rel.to_string_lossy().replace('\\', "/");
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

/// Lists non-ignored files under `root` (matching `rg --files`), capped at `MAX_FILE_LIST`.
pub fn list_workspace_files(root: &str, max_files: Option<usize>) -> SearchFilesListResult {
    let root_path = Path::new(root);
    if !root_path.exists() {
        return SearchFilesListResult {
            files: Vec::new(),
            truncated: false,
            error: Some("Search root does not exist".into()),
        };
    }
    let cap = max_files.unwrap_or(MAX_FILE_LIST).min(MAX_FILE_LIST);
    let mut files = Vec::new();
    let mut truncated = false;

    let walker = WalkBuilder::new(root_path)
        .hidden(true)
        .git_ignore(true)
        .build();
    for entry in walker.flatten() {
        if entry.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
            if let Some(rel) = normalize_rel(root_path, entry.path()) {
                files.push(rel);
                if files.len() >= cap {
                    truncated = true;
                    break;
                }
            }
        }
    }

    SearchFilesListResult {
        files,
        truncated,
        error: None,
    }
}

/// Searches workspace files in-memory using ripgrep's regex + searcher crates (zero `rg.exe` spawn).
pub fn search_workspace_files(
    root: &str,
    query: &str,
    case_sensitive: bool,
    is_regex: bool,
    include_ignored: bool,
    globs: &[String],
) -> SearchWorkspaceResult {
    let started = Instant::now();
    let root_path = Path::new(root);
    if query.trim().is_empty() {
        return SearchWorkspaceResult {
            files: Vec::new(),
            total_matches: 0,
            total_files: 0,
            truncated: false,
            elapsed_ms: started.elapsed().as_millis() as u64,
            error: None,
        };
    }
    if !root_path.exists() {
        return SearchWorkspaceResult {
            files: Vec::new(),
            total_matches: 0,
            total_files: 0,
            truncated: false,
            elapsed_ms: started.elapsed().as_millis() as u64,
            error: Some("Search root does not exist".into()),
        };
    }

    let mut matcher_builder = RegexMatcherBuilder::new();
    matcher_builder
        .case_insensitive(!case_sensitive)
        .fixed_strings(!is_regex);
    let matcher = match matcher_builder.build(query) {
        Ok(m) => m,
        Err(err) => {
            return SearchWorkspaceResult {
                files: Vec::new(),
                total_matches: 0,
                total_files: 0,
                truncated: false,
                elapsed_ms: started.elapsed().as_millis() as u64,
                error: Some(err.to_string()),
            };
        }
    };

    let mut walk_builder = WalkBuilder::new(root_path);
    walk_builder
        .hidden(!include_ignored)
        .git_ignore(!include_ignored)
        .git_global(!include_ignored)
        .git_exclude(!include_ignored);

    if !globs.is_empty() {
        let mut overrides = OverrideBuilder::new(root_path);
        for g in globs {
            let trimmed = g.trim();
            if !trimmed.is_empty() {
                if let Err(err) = overrides.add(trimmed) {
                    return SearchWorkspaceResult {
                        files: Vec::new(),
                        total_matches: 0,
                        total_files: 0,
                        truncated: false,
                        elapsed_ms: started.elapsed().as_millis() as u64,
                        error: Some(format!("invalid glob '{trimmed}': {err}")),
                    };
                }
            }
        }
        match overrides.build() {
            Ok(ov) => {
                walk_builder.overrides(ov);
            }
            Err(err) => {
                return SearchWorkspaceResult {
                    files: Vec::new(),
                    total_matches: 0,
                    total_files: 0,
                    truncated: false,
                    elapsed_ms: started.elapsed().as_millis() as u64,
                    error: Some(format!("invalid glob overrides: {err}")),
                };
            }
        }
    }

    let mut searcher = SearcherBuilder::new()
        .binary_detection(BinaryDetection::quit(b'\x00'))
        .line_number(true)
        .build();

    let mut files: Vec<SearchFileResultEntry> = Vec::new();
    let mut total_matches: usize = 0;
    let mut truncated = false;

    for entry in walk_builder.build().flatten() {
        if entry.depth() == 0 || !entry.file_type().map(|ft| ft.is_file()).unwrap_or(false) {
            continue;
        }
        let mut file_matches: Vec<SearchMatchEntry> = Vec::new();
        let mut hit_cap = false;
        let _ = searcher.search_path(
            &matcher,
            entry.path(),
            UTF8(|line_num, line| {
                if file_matches.len() >= MAX_MATCHES_PER_FILE
                    || total_matches + file_matches.len() >= MAX_TOTAL_MATCHES
                {
                    hit_cap = true;
                    return Ok(false);
                }
                let trimmed_line = line.trim_end_matches(&['\r', '\n'][..]);
                let mut submatches = Vec::new();
                let _ = grep_matcher::Matcher::find_iter(&matcher, trimmed_line.as_bytes(), |m| {
                    let text = trimmed_line
                        .get(m.start()..m.end())
                        .unwrap_or("")
                        .to_string();
                    submatches.push(SearchSubmatchEntry {
                        text,
                        start: m.start(),
                        end: m.end(),
                    });
                    true
                });
                let display_line = if trimmed_line.len() > MAX_LINE_LENGTH {
                    let mut end = MAX_LINE_LENGTH;
                    while !trimmed_line.is_char_boundary(end) && end > 0 {
                        end -= 1;
                    }
                    format!("{}…", &trimmed_line[..end])
                } else {
                    trimmed_line.to_string()
                };
                file_matches.push(SearchMatchEntry {
                    line_number: line_num as usize,
                    line: display_line,
                    submatches,
                });
                Ok(true)
            }),
        );

        if !file_matches.is_empty() {
            // Only hits need an owned, slash-normalized path in the response.
            let Some(rel) = normalize_rel(root_path, entry.path()) else {
                continue;
            };
            total_matches += file_matches.len();
            files.push(SearchFileResultEntry {
                path: rel,
                matches: file_matches,
            });
            if hit_cap || files.len() >= MAX_FILES || total_matches >= MAX_TOTAL_MATCHES {
                truncated = true;
                break;
            }
        }
    }

    let total_files = files.len();
    SearchWorkspaceResult {
        files,
        total_matches,
        total_files,
        truncated,
        elapsed_ms: started.elapsed().as_millis() as u64,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn lists_and_searches_workspace_files() {
        let base = std::env::temp_dir().join(format!("oxed-search-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("src")).unwrap();
        fs::write(base.join("src/alpha.ts"), "export const magicNeedle = 42\n").unwrap();
        fs::write(base.join("src/beta.ts"), "const other = 1\n").unwrap();

        let listed = list_workspace_files(base.to_str().unwrap(), None);
        assert!(listed.error.is_none());
        assert_eq!(listed.files.len(), 2);

        let res = search_workspace_files(
            base.to_str().unwrap(),
            "magicNeedle",
            true,
            false,
            false,
            &[],
        );
        assert!(res.error.is_none());
        assert_eq!(res.total_files, 1);
        assert_eq!(res.total_matches, 1);
        assert_eq!(res.files[0].path, "src/alpha.ts");
        assert_eq!(res.files[0].matches[0].line_number, 1);
        assert_eq!(res.files[0].matches[0].submatches[0].text, "magicNeedle");

        let misses = search_workspace_files(
            base.to_str().unwrap(),
            "not-present",
            true,
            false,
            false,
            &[],
        );
        assert_eq!(misses.total_files, 0);
        assert!(misses.files.is_empty());
        assert!(!misses.truncated);
        assert!(misses.error.is_none());

        let _ = fs::remove_dir_all(&base);
    }
}
