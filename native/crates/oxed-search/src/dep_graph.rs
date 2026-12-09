//! Static import/dependency graph engine for TypeScript/JS, Rust, and Python.
//!
//! Builds an internal & external dependency graph from in-memory `(path, content)` pairs,
//! detects cycles via Tarjan's SCC algorithm, computes transitive blast-radius reports,
//! and produces Kahn topological build layers.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};

/// Classification of an import specifier.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord, Hash)]
#[serde(rename_all = "camelCase")]
pub enum ImportKind {
    Relative,
    Package,
}

/// A single extracted import edge from one file to a target file or package.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportEdge {
    pub from: String,
    pub to: String,
    pub raw_specifier: String,
    pub kind: ImportKind,
    pub line: usize,
}

/// Complete static dependency graph across a set of source files.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ImportGraph {
    /// Sorted list of normalized file paths present in the graph.
    pub nodes: Vec<String>,
    /// All extracted import edges (both internal and external).
    pub edges: Vec<ImportEdge>,
    /// Forward adjacency list for internal resolved dependencies (`file -> sorted dependencies`).
    pub adjacency: BTreeMap<String, Vec<String>>,
    /// Reverse adjacency list for internal dependencies (`file -> sorted dependents`).
    pub reverse_adjacency: BTreeMap<String, Vec<String>>,
    /// External package specifiers per file (`file -> sorted packages`).
    pub external_packages: BTreeMap<String, Vec<String>>,
}

/// A single transitively impacted file in a blast-radius report.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BlastRadiusEntry {
    pub file: String,
    pub depth: usize,
    pub via: Option<String>,
}

/// Result of transitive reverse-dependency traversal from a set of changed files.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BlastRadiusReport {
    pub roots: Vec<String>,
    pub max_depth: usize,
    pub impacted: Vec<BlastRadiusEntry>,
    pub direct_dependents: Vec<String>,
    pub total_impacted: usize,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SourceLang {
    TypeScriptJs,
    Rust,
    Python,
    Other,
}

#[derive(Debug, Clone)]
struct RawImport {
    specifier: String,
    kind: ImportKind,
    line: usize,
    /// Optional explicit resolved candidate (used for Rust `mod` and Python `from . import x`).
    resolved_hint: Option<String>,
}

/// Builds a static import/dependency graph from `(file_path, file_content)` pairs.
pub fn build_import_graph(files: &[(String, String)]) -> ImportGraph {
    let mut normalized_files: Vec<(String, &str)> = Vec::with_capacity(files.len());
    let mut known_files: BTreeSet<String> = BTreeSet::new();

    for (path, content) in files {
        let norm = normalize_path(path);
        known_files.insert(norm.clone());
        normalized_files.push((norm, content.as_str()));
    }

    let nodes: Vec<String> = known_files.iter().cloned().collect();
    let mut adj_sets: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut rev_sets: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let mut pkg_sets: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();

    for node in &nodes {
        adj_sets.insert(node.clone(), BTreeSet::new());
        rev_sets.insert(node.clone(), BTreeSet::new());
    }

    let mut edges: Vec<ImportEdge> = Vec::new();
    let mut seen_edges: HashSet<(String, String, String, usize)> = HashSet::new();

    for (from_path, content) in &normalized_files {
        let lang = detect_language(from_path);
        let raw_imports = match lang {
            SourceLang::TypeScriptJs => extract_ts_js_imports(content),
            SourceLang::Rust => extract_rust_imports(from_path, content, &known_files),
            SourceLang::Python => extract_python_imports(from_path, content, &known_files),
            SourceLang::Other => Vec::new(),
        };

        for raw in raw_imports {
            let (resolved_target, final_kind) = match lang {
                SourceLang::TypeScriptJs => {
                    if raw.kind == ImportKind::Relative {
                        let resolved = resolve_ts_js_relative(from_path, &raw.specifier, &known_files);
                        (resolved, ImportKind::Relative)
                    } else {
                        (extract_js_package_name(&raw.specifier), ImportKind::Package)
                    }
                }
                SourceLang::Rust => {
                    if let Some(hint) = raw.resolved_hint {
                        (hint, ImportKind::Relative)
                    } else if raw.kind == ImportKind::Relative {
                        let resolved = resolve_rust_use_path(from_path, &raw.specifier, &known_files);
                        (resolved.unwrap_or_else(|| raw.specifier.clone()), ImportKind::Relative)
                    } else {
                        (raw.specifier.clone(), ImportKind::Package)
                    }
                }
                SourceLang::Python => {
                    if let Some(hint) = raw.resolved_hint {
                        (hint, ImportKind::Relative)
                    } else if raw.kind == ImportKind::Relative {
                        let resolved = resolve_python_relative(from_path, &raw.specifier, &known_files);
                        (resolved.unwrap_or_else(|| raw.specifier.clone()), ImportKind::Relative)
                    } else if let Some(internal) = resolve_python_absolute(from_path, &raw.specifier, &known_files) {
                        (internal, ImportKind::Relative)
                    } else {
                        let top_pkg = raw.specifier.split('.').next().unwrap_or(&raw.specifier).to_string();
                        (top_pkg, ImportKind::Package)
                    }
                }
                SourceLang::Other => (raw.specifier.clone(), raw.kind),
            };

            let edge_key = (
                from_path.clone(),
                resolved_target.clone(),
                raw.specifier.clone(),
                raw.line,
            );
            if !seen_edges.insert(edge_key) {
                continue;
            }

            if known_files.contains(&resolved_target) {
                if let Some(deps) = adj_sets.get_mut(from_path) {
                    deps.insert(resolved_target.clone());
                }
                if let Some(rdeps) = rev_sets.get_mut(&resolved_target) {
                    rdeps.insert(from_path.clone());
                }
            } else if final_kind == ImportKind::Package {
                pkg_sets
                    .entry(from_path.clone())
                    .or_default()
                    .insert(resolved_target.clone());
            }

            edges.push(ImportEdge {
                from: from_path.clone(),
                to: resolved_target,
                raw_specifier: raw.specifier,
                kind: final_kind,
                line: raw.line,
            });
        }
    }

    let adjacency = adj_sets
        .into_iter()
        .map(|(k, v)| (k, v.into_iter().collect()))
        .collect();
    let reverse_adjacency = rev_sets
        .into_iter()
        .map(|(k, v)| (k, v.into_iter().collect()))
        .collect();
    let external_packages = pkg_sets
        .into_iter()
        .map(|(k, v)| (k, v.into_iter().collect()))
        .collect();

    ImportGraph {
        nodes,
        edges,
        adjacency,
        reverse_adjacency,
        external_packages,
    }
}

/// Detects all directed dependency cycles in the graph using Tarjan's SCC algorithm.
///
/// Each returned cycle is a canonicalized list of file paths (rotated so the
/// lexicographically smallest path comes first). The outer list is sorted deterministically.
pub fn detect_cycles(graph: &ImportGraph) -> Vec<Vec<String>> {
    let sccs = tarjan_scc(graph);
    let mut cycles: Vec<Vec<String>> = Vec::new();
    let mut seen_canonical: HashSet<Vec<String>> = HashSet::new();

    for mut scc in sccs {
        scc.sort();
        if scc.len() == 1 {
            let node = &scc[0];
            let has_self_loop = graph
                .adjacency
                .get(node)
                .map(|deps| deps.iter().any(|d| d == node))
                .unwrap_or(false);
            if has_self_loop {
                let cycle = vec![node.clone()];
                if seen_canonical.insert(cycle.clone()) {
                    cycles.push(cycle);
                }
            }
            continue;
        }

        let scc_set: HashSet<&str> = scc.iter().map(|s| s.as_str()).collect();
        let mut covered: HashSet<String> = HashSet::new();

        for start in &scc {
            if covered.contains(start) {
                continue;
            }
            if let Some(cycle) = shortest_cycle_in_scc(start, &scc_set, graph) {
                let canonical = canonicalize_cycle(cycle);
                for node in &canonical {
                    covered.insert(node.clone());
                }
                if seen_canonical.insert(canonical.clone()) {
                    cycles.push(canonical);
                }
            }
        }
    }

    cycles.sort();
    cycles
}

/// Computes the transitive reverse-dependency blast radius for `changed_files` up to `max_depth`.
pub fn compute_blast_radius(
    graph: &ImportGraph,
    changed_files: &[String],
    max_depth: usize,
) -> BlastRadiusReport {
    let mut root_set: BTreeSet<String> = BTreeSet::new();
    for file in changed_files {
        root_set.insert(normalize_path(file));
    }
    let roots: Vec<String> = root_set.iter().cloned().collect();

    let mut visited: HashSet<String> = roots.iter().cloned().collect();
    let mut queue: VecDeque<(String, usize)> = VecDeque::new();
    for root in &roots {
        queue.push_back((root.clone(), 0));
    }

    let mut impacted: Vec<BlastRadiusEntry> = Vec::new();
    let mut truncated = false;

    while let Some((current, depth)) = queue.pop_front() {
        let Some(dependents) = graph.reverse_adjacency.get(&current) else {
            continue;
        };

        for dep in dependents {
            if visited.contains(dep) {
                continue;
            }
            if depth >= max_depth {
                truncated = true;
                continue;
            }
            visited.insert(dep.clone());
            impacted.push(BlastRadiusEntry {
                file: dep.clone(),
                depth: depth + 1,
                via: Some(current.clone()),
            });
            queue.push_back((dep.clone(), depth + 1));
        }
    }

    impacted.sort_by(|a, b| a.depth.cmp(&b.depth).then_with(|| a.file.cmp(&b.file)));

    let direct_dependents: Vec<String> = impacted
        .iter()
        .filter(|e| e.depth == 1)
        .map(|e| e.file.clone())
        .collect();
    let total_impacted = impacted.len();

    BlastRadiusReport {
        roots,
        max_depth,
        impacted,
        direct_dependents,
        total_impacted,
        truncated,
    }
}

/// Computes topological dependency layers using Kahn's algorithm.
///
/// Layer 0 contains leaf nodes with zero internal dependencies. Each subsequent layer
/// contains nodes whose dependencies all reside in earlier layers.
/// Returns `Err(cycles)` if the graph contains one or more dependency cycles.
pub fn topological_layers(graph: &ImportGraph) -> Result<Vec<Vec<String>>, Vec<Vec<String>>> {
    let mut in_degree: BTreeMap<String, usize> = BTreeMap::new();
    for node in &graph.nodes {
        let dep_count = graph
            .adjacency
            .get(node)
            .map(|deps| deps.len())
            .unwrap_or(0);
        in_degree.insert(node.clone(), dep_count);
    }

    let mut current_layer: Vec<String> = in_degree
        .iter()
        .filter(|(_, &deg)| deg == 0)
        .map(|(node, _)| node.clone())
        .collect();
    current_layer.sort();

    let mut layers: Vec<Vec<String>> = Vec::new();
    let mut placed_count = 0usize;

    while !current_layer.is_empty() {
        placed_count += current_layer.len();
        let mut next_layer: Vec<String> = Vec::new();

        for node in &current_layer {
            if let Some(dependents) = graph.reverse_adjacency.get(node) {
                for dep in dependents {
                    if let Some(deg) = in_degree.get_mut(dep) {
                        *deg = deg.saturating_sub(1);
                        if *deg == 0 {
                            next_layer.push(dep.clone());
                        }
                    }
                }
            }
        }

        layers.push(current_layer);
        next_layer.sort();
        next_layer.dedup();
        current_layer = next_layer;
    }

    if placed_count < graph.nodes.len() {
        return Err(detect_cycles(graph));
    }

    Ok(layers)
}

// ---------------------------------------------------------------------------
// Graph helpers (Tarjan SCC & shortest cycle)
// ---------------------------------------------------------------------------

struct TarjanState {
    index: usize,
    indices: HashMap<String, usize>,
    lowlink: HashMap<String, usize>,
    stack: Vec<String>,
    on_stack: HashSet<String>,
    sccs: Vec<Vec<String>>,
}

fn tarjan_scc(graph: &ImportGraph) -> Vec<Vec<String>> {
    let mut state = TarjanState {
        index: 0,
        indices: HashMap::new(),
        lowlink: HashMap::new(),
        stack: Vec::new(),
        on_stack: HashSet::new(),
        sccs: Vec::new(),
    };

    for node in &graph.nodes {
        if !state.indices.contains_key(node) {
            strongconnect(node, graph, &mut state);
        }
    }

    state.sccs
}

fn strongconnect(v: &str, graph: &ImportGraph, state: &mut TarjanState) {
    let idx = state.index;
    state.index += 1;
    state.indices.insert(v.to_string(), idx);
    state.lowlink.insert(v.to_string(), idx);
    state.stack.push(v.to_string());
    state.on_stack.insert(v.to_string());

    if let Some(neighbors) = graph.adjacency.get(v) {
        for w in neighbors {
            if !state.indices.contains_key(w.as_str()) {
                strongconnect(w, graph, state);
                let low_v = state.lowlink[v];
                let low_w = state.lowlink[w.as_str()];
                if low_w < low_v {
                    state.lowlink.insert(v.to_string(), low_w);
                }
            } else if state.on_stack.contains(w.as_str()) {
                let low_v = state.lowlink[v];
                let idx_w = state.indices[w.as_str()];
                if idx_w < low_v {
                    state.lowlink.insert(v.to_string(), idx_w);
                }
            }
        }
    }

    if state.lowlink[v] == state.indices[v] {
        let mut scc = Vec::new();
        while let Some(w) = state.stack.pop() {
            state.on_stack.remove(&w);
            let done = w == v;
            scc.push(w);
            if done {
                break;
            }
        }
        state.sccs.push(scc);
    }
}

fn shortest_cycle_in_scc(
    start: &str,
    scc_set: &HashSet<&str>,
    graph: &ImportGraph,
) -> Option<Vec<String>> {
    let mut queue: VecDeque<String> = VecDeque::new();
    let mut parent: HashMap<String, String> = HashMap::new();
    let mut visited: HashSet<String> = HashSet::new();

    if let Some(neighbors) = graph.adjacency.get(start) {
        for next in neighbors {
            if !scc_set.contains(next.as_str()) {
                continue;
            }
            if next == start {
                return Some(vec![start.to_string()]);
            }
            if visited.insert(next.clone()) {
                parent.insert(next.clone(), start.to_string());
                queue.push_back(next.clone());
            }
        }
    }

    while let Some(curr) = queue.pop_front() {
        let Some(neighbors) = graph.adjacency.get(&curr) else {
            continue;
        };
        for next in neighbors {
            if !scc_set.contains(next.as_str()) {
                continue;
            }
            if next == start {
                let mut path = vec![curr.clone()];
                let mut cursor = curr.as_str();
                while let Some(prev) = parent.get(cursor) {
                    path.push(prev.clone());
                    if prev == start {
                        break;
                    }
                    cursor = prev.as_str();
                }
                path.reverse();
                return Some(path);
            }
            if visited.insert(next.clone()) {
                parent.insert(next.clone(), curr.clone());
                queue.push_back(next.clone());
            }
        }
    }

    None
}

fn canonicalize_cycle(mut cycle: Vec<String>) -> Vec<String> {
    if cycle.len() <= 1 {
        return cycle;
    }
    if let Some((min_idx, _)) = cycle.iter().enumerate().min_by(|(_, a), (_, b)| a.cmp(b)) {
        cycle.rotate_left(min_idx);
    }
    cycle
}

// ---------------------------------------------------------------------------
// Path & language helpers
// ---------------------------------------------------------------------------

fn normalize_path(path: &str) -> String {
    let replaced = path.replace('\\', "/");
    let has_leading_slash = replaced.starts_with('/');
    let mut parts: Vec<&str> = Vec::new();

    for seg in replaced.split('/') {
        match seg {
            "" | "." => continue,
            ".." => {
                if let Some(&last) = parts.last() {
                    if last != ".." {
                        parts.pop();
                        continue;
                    }
                }
                if !has_leading_slash {
                    parts.push("..");
                }
            }
            other => parts.push(other),
        }
    }

    if has_leading_slash {
        format!("/{}", parts.join("/"))
    } else {
        parts.join("/")
    }
}

fn parent_dir(path: &str) -> &str {
    match path.rfind('/') {
        Some(idx) => &path[..idx],
        None => "",
    }
}

fn join_and_normalize(base_dir: &str, rel: &str) -> String {
    if base_dir.is_empty() {
        normalize_path(rel)
    } else {
        normalize_path(&format!("{base_dir}/{rel}"))
    }
}

fn detect_language(path: &str) -> SourceLang {
    let ext = path
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "ts" | "tsx" | "js" | "jsx" | "mjs" | "cjs" | "mts" | "cts" => SourceLang::TypeScriptJs,
        "rs" => SourceLang::Rust,
        "py" | "pyi" => SourceLang::Python,
        _ => SourceLang::Other,
    }
}

// ---------------------------------------------------------------------------
// Comment stripping
// ---------------------------------------------------------------------------

fn strip_c_style_comments(content: &str, single_quote_strings: bool) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    let mut in_block = false;

    for (idx, line) in content.lines().enumerate() {
        let chars: Vec<char> = line.chars().collect();
        let len = chars.len();
        let mut i = 0usize;
        let mut cleaned = String::with_capacity(line.len());
        let mut in_string: Option<char> = None;

        while i < len {
            if in_block {
                if i + 1 < len && chars[i] == '*' && chars[i + 1] == '/' {
                    in_block = false;
                    cleaned.push(' ');
                    i += 2;
                } else {
                    i += 1;
                }
                continue;
            }

            if let Some(q) = in_string {
                cleaned.push(chars[i]);
                if chars[i] == '\\' && i + 1 < len {
                    cleaned.push(chars[i + 1]);
                    i += 2;
                    continue;
                }
                if chars[i] == q {
                    in_string = None;
                }
                i += 1;
                continue;
            }

            if i + 1 < len && chars[i] == '/' && chars[i + 1] == '/' {
                break;
            }
            if i + 1 < len && chars[i] == '/' && chars[i + 1] == '*' {
                in_block = true;
                cleaned.push(' ');
                i += 2;
                continue;
            }
            if chars[i] == '"' || (single_quote_strings && (chars[i] == '\'' || chars[i] == '`')) {
                in_string = Some(chars[i]);
                cleaned.push(chars[i]);
                i += 1;
                continue;
            }

            cleaned.push(chars[i]);
            i += 1;
        }

        out.push((idx + 1, cleaned));
    }

    out
}

fn strip_python_comments_and_docstrings(content: &str) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    let mut in_triple: Option<char> = None;

    for (idx, line) in content.lines().enumerate() {
        let chars: Vec<char> = line.chars().collect();
        let len = chars.len();
        let mut i = 0usize;
        let mut cleaned = String::with_capacity(line.len());
        let mut in_string: Option<char> = None;

        while i < len {
            if let Some(q) = in_triple {
                if i + 2 < len && chars[i] == q && chars[i + 1] == q && chars[i + 2] == q {
                    in_triple = None;
                    i += 3;
                } else {
                    i += 1;
                }
                continue;
            }

            if let Some(q) = in_string {
                cleaned.push(chars[i]);
                if chars[i] == '\\' && i + 1 < len {
                    cleaned.push(chars[i + 1]);
                    i += 2;
                    continue;
                }
                if chars[i] == q {
                    in_string = None;
                }
                i += 1;
                continue;
            }

            if chars[i] == '#' {
                break;
            }
            if (chars[i] == '"' || chars[i] == '\'')
                && i + 2 < len
                && chars[i + 1] == chars[i]
                && chars[i + 2] == chars[i]
            {
                in_triple = Some(chars[i]);
                i += 3;
                continue;
            }
            if chars[i] == '"' || chars[i] == '\'' {
                in_string = Some(chars[i]);
                cleaned.push(chars[i]);
                i += 1;
                continue;
            }

            cleaned.push(chars[i]);
            i += 1;
        }

        out.push((idx + 1, cleaned));
    }

    out
}

// ---------------------------------------------------------------------------
// TypeScript / JavaScript extraction & resolution
// ---------------------------------------------------------------------------

fn is_ident_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || ch == '_' || ch == '$'
}

fn extract_ts_js_imports(content: &str) -> Vec<RawImport> {
    let lines = strip_c_style_comments(content, true);
    let mut imports = Vec::new();

    for (line_no, line) in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        // 1. Side-effect import: `import './polyfill'` or `import "pkg"`
        if let Some(rest) = strip_keyword_prefix(trimmed, "import") {
            let rest = rest.trim_start();
            if let Some((spec, _)) = parse_quoted_literal(rest) {
                push_ts_js_import(&mut imports, spec, line_no);
            }
        }

        // 2. Scan line for `from '...'`, `require('...')`, and dynamic `import('...')`
        let bytes = line.as_bytes();
        let len = bytes.len();
        let mut i = 0usize;
        let mut in_string: Option<u8> = None;

        while i < len {
            let b = bytes[i];
            if let Some(q) = in_string {
                if b == b'\\' && i + 1 < len {
                    i += 2;
                    continue;
                }
                if b == q {
                    in_string = None;
                }
                i += 1;
                continue;
            }
            if !line.is_char_boundary(i) {
                i += 1;
                continue;
            }
            if b == b'\'' || b == b'"' || b == b'`' {
                in_string = Some(b);
                i += 1;
                continue;
            }

            let prev_ok = i == 0 || {
                let prev = bytes[i - 1] as char;
                !is_ident_char(prev) && prev != '.'
            };

            if prev_ok && line[i..].starts_with("from") {
                let after_kw = &line[i + 4..];
                let starts_ws = after_kw.starts_with(char::is_whitespace);
                if starts_ws {
                    let rest = after_kw.trim_start();
                    if let Some((spec, consumed)) = parse_quoted_literal(rest) {
                        push_ts_js_import(&mut imports, spec, line_no);
                        let ws_len = after_kw.len() - rest.len();
                        i += 4 + ws_len + consumed;
                        continue;
                    }
                }
            }

            if prev_ok && line[i..].starts_with("require") {
                let after_kw = &line[i + 7..];
                if let Some((spec, consumed)) = parse_call_string_arg(after_kw) {
                    push_ts_js_import(&mut imports, spec, line_no);
                    i += 7 + consumed;
                    continue;
                }
            }

            if prev_ok && line[i..].starts_with("import") {
                let after_kw = &line[i + 6..];
                if let Some((spec, consumed)) = parse_call_string_arg(after_kw) {
                    push_ts_js_import(&mut imports, spec, line_no);
                    i += 6 + consumed;
                    continue;
                }
            }

            i += 1;
        }
    }

    imports
}

fn push_ts_js_import(imports: &mut Vec<RawImport>, spec: String, line: usize) {
    if spec.is_empty() {
        return;
    }
    let kind = if spec.starts_with("./")
        || spec.starts_with("../")
        || spec == "."
        || spec == ".."
    {
        ImportKind::Relative
    } else {
        ImportKind::Package
    };
    imports.push(RawImport {
        specifier: spec,
        kind,
        line,
        resolved_hint: None,
    });
}

fn strip_keyword_prefix<'a>(s: &'a str, kw: &str) -> Option<&'a str> {
    let rest = s.strip_prefix(kw)?;
    if rest.is_empty() || rest.starts_with(|c: char| !is_ident_char(c)) {
        Some(rest)
    } else {
        None
    }
}

fn parse_quoted_literal(s: &str) -> Option<(String, usize)> {
    let mut chars = s.char_indices();
    let (_, quote) = chars.next()?;
    if quote != '\'' && quote != '"' {
        return None;
    }
    let mut value = String::new();
    let mut escaped = false;
    for (idx, ch) in chars {
        if escaped {
            value.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' {
            escaped = true;
            continue;
        }
        if ch == quote {
            return Some((value, idx + ch.len_utf8()));
        }
        value.push(ch);
    }
    None
}

fn parse_call_string_arg(s: &str) -> Option<(String, usize)> {
    let trimmed = s.trim_start();
    let ws1 = s.len() - trimmed.len();
    let after_open = trimmed.strip_prefix('(')?;
    let inner = after_open.trim_start();
    let ws2 = after_open.len() - inner.len();
    let (spec, lit_len) = parse_quoted_literal(inner)?;
    let after_lit = inner[lit_len..].trim_start();
    if !after_lit.starts_with(')') {
        return None;
    }
    let ws3 = inner[lit_len..].len() - after_lit.len();
    Some((spec, ws1 + 1 + ws2 + lit_len + ws3 + 1))
}

fn extract_js_package_name(specifier: &str) -> String {
    if specifier.starts_with('@') {
        let mut parts = specifier.split('/');
        if let (Some(scope), Some(pkg)) = (parts.next(), parts.next()) {
            return format!("{scope}/{pkg}");
        }
    }
    specifier.split('/').next().unwrap_or(specifier).to_string()
}

fn resolve_ts_js_relative(
    from_path: &str,
    specifier: &str,
    known_files: &BTreeSet<String>,
) -> String {
    let base = join_and_normalize(parent_dir(from_path), specifier);
    if known_files.contains(&base) {
        return base;
    }

    // Handle TypeScript ESM imports written with `.js` / `.mjs` / `.cjs` extensions.
    for (js_ext, ts_alts) in [
        (".js", &[".ts", ".tsx", ".mts", ".cts"][..]),
        (".jsx", &[".tsx", ".ts"][..]),
        (".mjs", &[".mts", ".ts"][..]),
        (".cjs", &[".cts", ".ts"][..]),
    ] {
        if let Some(stem) = base.strip_suffix(js_ext) {
            for alt in ts_alts {
                let candidate = format!("{stem}{alt}");
                if known_files.contains(&candidate) {
                    return candidate;
                }
            }
        }
    }

    const EXTS: &[&str] = &[
        ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts",
    ];
    for ext in EXTS {
        let candidate = format!("{base}{ext}");
        if known_files.contains(&candidate) {
            return candidate;
        }
    }

    const INDEXES: &[&str] = &[
        "/index.ts",
        "/index.tsx",
        "/index.js",
        "/index.jsx",
        "/index.mjs",
        "/index.cjs",
    ];
    for idx in INDEXES {
        let candidate = format!("{base}{idx}");
        if known_files.contains(&candidate) {
            return candidate;
        }
    }

    base
}

// ---------------------------------------------------------------------------
// Rust extraction & resolution
// ---------------------------------------------------------------------------

fn strip_rust_visibility(s: &str) -> &str {
    let trimmed = s.trim_start();
    let Some(after_pub) = strip_keyword_prefix(trimmed, "pub") else {
        return trimmed;
    };
    let after_pub = after_pub.trim_start();
    if let Some(after_paren) = after_pub.strip_prefix('(') {
        if let Some(close_idx) = after_paren.find(')') {
            return after_paren[close_idx + 1..].trim_start();
        }
    }
    after_pub
}

fn extract_rust_imports(
    from_path: &str,
    content: &str,
    known_files: &BTreeSet<String>,
) -> Vec<RawImport> {
    let lines = strip_c_style_comments(content, false);
    let mut imports = Vec::new();

    for (line_no, line) in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }

        let stmt = strip_rust_visibility(trimmed);

        // `mod foo;`
        if let Some(after_mod) = strip_keyword_prefix(stmt, "mod") {
            let after_mod = after_mod.trim_start();
            if let Some(name_part) = after_mod.strip_suffix(';') {
                let mod_name = name_part.trim();
                if !mod_name.is_empty()
                    && mod_name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
                {
                    let resolved = resolve_rust_mod(from_path, mod_name, known_files);
                    imports.push(RawImport {
                        specifier: format!("mod {mod_name}"),
                        kind: ImportKind::Relative,
                        line: line_no,
                        resolved_hint: resolved,
                    });
                }
            }
            continue;
        }

        // `use ...;`
        if let Some(after_use) = strip_keyword_prefix(stmt, "use") {
            let use_body = after_use.trim().trim_end_matches(';').trim();
            if use_body.is_empty() {
                continue;
            }
            for expanded in expand_rust_use_tree(use_body) {
                let clean = expanded
                    .split(" as ")
                    .next()
                    .unwrap_or(&expanded)
                    .trim()
                    .trim_start_matches("::");
                if clean.is_empty() {
                    continue;
                }
                let first_seg = clean.split("::").next().unwrap_or("");
                if matches!(first_seg, "crate" | "super" | "self") {
                    let resolved = resolve_rust_use_path(from_path, clean, known_files);
                    imports.push(RawImport {
                        specifier: clean.to_string(),
                        kind: ImportKind::Relative,
                        line: line_no,
                        resolved_hint: resolved,
                    });
                } else if !first_seg.is_empty() {
                    imports.push(RawImport {
                        specifier: first_seg.to_string(),
                        kind: ImportKind::Package,
                        line: line_no,
                        resolved_hint: None,
                    });
                }
            }
        }
    }

    imports
}

fn expand_rust_use_tree(expr: &str) -> Vec<String> {
    let trimmed = expr.trim();
    let Some(open_idx) = trimmed.find('{') else {
        return vec![trimmed.to_string()];
    };
    let Some(close_idx) = trimmed.rfind('}') else {
        return vec![trimmed.to_string()];
    };
    if close_idx <= open_idx {
        return vec![trimmed.to_string()];
    }

    let prefix = trimmed[..open_idx].trim().trim_end_matches("::");
    let inner = &trimmed[open_idx + 1..close_idx];
    let mut out = Vec::new();

    for part in split_top_level_commas(inner) {
        let item = part.trim();
        if item.is_empty() {
            continue;
        }
        if item == "self" {
            if !prefix.is_empty() {
                out.push(prefix.to_string());
            }
            continue;
        }
        for sub in expand_rust_use_tree(item) {
            if prefix.is_empty() {
                out.push(sub);
            } else {
                out.push(format!("{prefix}::{sub}"));
            }
        }
    }

    out
}

fn split_top_level_commas(s: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth = 0usize;
    let mut start = 0usize;

    for (idx, ch) in s.char_indices() {
        match ch {
            '{' => depth += 1,
            '}' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                parts.push(&s[start..idx]);
                start = idx + 1;
            }
            _ => {}
        }
    }
    if start <= s.len() {
        parts.push(&s[start..]);
    }
    parts
}

fn find_rust_crate_root(from_path: &str, known_files: &BTreeSet<String>) -> String {
    let mut dir = parent_dir(from_path).to_string();
    loop {
        let lib_rs = join_and_normalize(&dir, "lib.rs");
        let main_rs = join_and_normalize(&dir, "main.rs");
        if known_files.contains(&lib_rs) || known_files.contains(&main_rs) {
            return dir;
        }
        if dir.ends_with("/src") || dir == "src" {
            return dir;
        }
        if dir.is_empty() {
            return String::new();
        }
        dir = parent_dir(&dir).to_string();
    }
}

fn resolve_rust_mod(
    from_path: &str,
    mod_name: &str,
    known_files: &BTreeSet<String>,
) -> Option<String> {
    let file_name = from_path.rsplit('/').next().unwrap_or(from_path);
    let dir = parent_dir(from_path);

    let mut search_dirs: Vec<String> = Vec::new();
    if matches!(file_name, "lib.rs" | "main.rs" | "mod.rs") {
        search_dirs.push(dir.to_string());
    } else {
        let stem = file_name.strip_suffix(".rs").unwrap_or(file_name);
        search_dirs.push(join_and_normalize(dir, stem));
        search_dirs.push(dir.to_string());
    }

    for base in search_dirs {
        let direct = join_and_normalize(&base, &format!("{mod_name}.rs"));
        if known_files.contains(&direct) {
            return Some(direct);
        }
        let nested = join_and_normalize(&base, &format!("{mod_name}/mod.rs"));
        if known_files.contains(&nested) {
            return Some(nested);
        }
    }

    None
}

fn resolve_rust_use_path(
    from_path: &str,
    use_path: &str,
    known_files: &BTreeSet<String>,
) -> Option<String> {
    let segments: Vec<&str> = use_path.split("::").filter(|s| !s.is_empty()).collect();
    if segments.is_empty() {
        return None;
    }

    let (base_dir, rest) = match segments[0] {
        "crate" => (find_rust_crate_root(from_path, known_files), &segments[1..]),
        "super" => {
            let file_name = from_path.rsplit('/').next().unwrap_or(from_path);
            let mut dir = parent_dir(from_path).to_string();
            let mut idx = 0usize;
            while idx < segments.len() && segments[idx] == "super" {
                if idx == 0 && !matches!(file_name, "mod.rs" | "lib.rs" | "main.rs") {
                    // For `src/a/b.rs`, `super::` refers to `src/a/`
                } else {
                    dir = parent_dir(&dir).to_string();
                }
                idx += 1;
            }
            (dir, &segments[idx..])
        }
        "self" => {
            let file_name = from_path.rsplit('/').next().unwrap_or(from_path);
            let dir = if matches!(file_name, "mod.rs" | "lib.rs" | "main.rs") {
                parent_dir(from_path).to_string()
            } else {
                let stem = file_name.strip_suffix(".rs").unwrap_or(file_name);
                join_and_normalize(parent_dir(from_path), stem)
            };
            (dir, &segments[1..])
        }
        _ => return None,
    };

    if rest.is_empty() {
        let mod_rs = join_and_normalize(&base_dir, "mod.rs");
        if known_files.contains(&mod_rs) {
            return Some(mod_rs);
        }
        let lib_rs = join_and_normalize(&base_dir, "lib.rs");
        if known_files.contains(&lib_rs) {
            return Some(lib_rs);
        }
        return None;
    }

    // Try longest-to-shortest module prefix (since trailing segments may be types/functions).
    for end in (1..=rest.len()).rev() {
        let rel = rest[..end].join("/");
        let file_candidate = join_and_normalize(&base_dir, &format!("{rel}.rs"));
        if known_files.contains(&file_candidate) {
            return Some(file_candidate);
        }
        let mod_candidate = join_and_normalize(&base_dir, &format!("{rel}/mod.rs"));
        if known_files.contains(&mod_candidate) {
            return Some(mod_candidate);
        }
    }

    None
}

// ---------------------------------------------------------------------------
// Python extraction & resolution
// ---------------------------------------------------------------------------

fn extract_python_imports(
    from_path: &str,
    content: &str,
    known_files: &BTreeSet<String>,
) -> Vec<RawImport> {
    let lines = strip_python_comments_and_docstrings(content);
    let mut imports = Vec::new();

    for (line_no, line) in lines {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        // `import a, b.c as d`
        if let Some(after_import) = strip_keyword_prefix(trimmed, "import") {
            for part in after_import.split(',') {
                let module = part
                    .split(" as ")
                    .next()
                    .unwrap_or("")
                    .trim();
                if module.is_empty() || module.contains(' ') {
                    continue;
                }
                imports.push(RawImport {
                    specifier: module.to_string(),
                    kind: ImportKind::Package,
                    line: line_no,
                    resolved_hint: None,
                });
            }
            continue;
        }

        // `from <module> import <names>`
        if let Some(after_from) = strip_keyword_prefix(trimmed, "from") {
            let after_from = after_from.trim_start();
            let Some(import_pos) = find_keyword(after_from, "import") else {
                continue;
            };
            let module_spec = after_from[..import_pos].trim();
            let imported_names = after_from[import_pos + 6..]
                .trim()
                .trim_start_matches('(')
                .trim_end_matches(')')
                .trim();

            if module_spec.is_empty() {
                continue;
            }

            if module_spec.starts_with('.') {
                let dots = module_spec.chars().take_while(|&c| c == '.').count();
                let rest_mod = &module_spec[dots..];
                if rest_mod.is_empty() {
                    // `from . import foo, bar`
                    for item in imported_names.split(',') {
                        let name = item.split(" as ").next().unwrap_or("").trim();
                        if name.is_empty() || name == "*" {
                            continue;
                        }
                        let combined = format!("{module_spec}{name}");
                        let resolved = resolve_python_relative(from_path, &combined, known_files);
                        imports.push(RawImport {
                            specifier: combined,
                            kind: ImportKind::Relative,
                            line: line_no,
                            resolved_hint: resolved,
                        });
                    }
                } else {
                    let resolved = resolve_python_relative(from_path, module_spec, known_files);
                    if resolved.is_some() {
                        imports.push(RawImport {
                            specifier: module_spec.to_string(),
                            kind: ImportKind::Relative,
                            line: line_no,
                            resolved_hint: resolved,
                        });
                    } else {
                        let mut matched_sub = false;
                        for item in imported_names.split(',') {
                            let name = item.split(" as ").next().unwrap_or("").trim();
                            if name.is_empty() || name == "*" {
                                continue;
                            }
                            let combined = format!("{module_spec}.{name}");
                            if let Some(sub_res) =
                                resolve_python_relative(from_path, &combined, known_files)
                            {
                                imports.push(RawImport {
                                    specifier: combined,
                                    kind: ImportKind::Relative,
                                    line: line_no,
                                    resolved_hint: Some(sub_res),
                                });
                                matched_sub = true;
                            }
                        }
                        if !matched_sub {
                            imports.push(RawImport {
                                specifier: module_spec.to_string(),
                                kind: ImportKind::Relative,
                                line: line_no,
                                resolved_hint: None,
                            });
                        }
                    }
                }
            } else {
                // Absolute `from pkg.mod import x` — check if `pkg.mod` or `pkg.mod.x` is an internal file
                let resolved = resolve_python_absolute(from_path, module_spec, known_files)
                    .or_else(|| {
                        for item in imported_names.split(',') {
                            let name = item.split(" as ").next().unwrap_or("").trim();
                            if name.is_empty() || name == "*" {
                                continue;
                            }
                            let full = format!("{module_spec}.{name}");
                            if let Some(found) = resolve_python_absolute(from_path, &full, known_files) {
                                return Some(found);
                            }
                        }
                        None
                    });
                let kind = if resolved.is_some() {
                    ImportKind::Relative
                } else {
                    ImportKind::Package
                };
                imports.push(RawImport {
                    specifier: module_spec.to_string(),
                    kind,
                    line: line_no,
                    resolved_hint: resolved,
                });
            }
        }
    }

    imports
}

fn find_keyword(s: &str, kw: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let kw_bytes = kw.as_bytes();
    let kw_len = kw_bytes.len();
    if bytes.len() < kw_len {
        return None;
    }
    for i in 0..=bytes.len() - kw_len {
        if &bytes[i..i + kw_len] == kw_bytes {
            let left_ok = i == 0 || bytes[i - 1].is_ascii_whitespace();
            let right_ok =
                i + kw_len == bytes.len() || bytes[i + kw_len].is_ascii_whitespace();
            if left_ok && right_ok {
                return Some(i);
            }
        }
    }
    None
}

fn resolve_python_relative(
    from_path: &str,
    specifier: &str,
    known_files: &BTreeSet<String>,
) -> Option<String> {
    let dots = specifier.chars().take_while(|&c| c == '.').count();
    if dots == 0 {
        return None;
    }
    let rest = &specifier[dots..];
    let mut base = parent_dir(from_path).to_string();
    for _ in 1..dots {
        base = parent_dir(&base).to_string();
    }

    let rel_path = rest.replace('.', "/");
    if rel_path.is_empty() {
        let init = join_and_normalize(&base, "__init__.py");
        if known_files.contains(&init) {
            return Some(init);
        }
        return None;
    }

    let py_file = join_and_normalize(&base, &format!("{rel_path}.py"));
    if known_files.contains(&py_file) {
        return Some(py_file);
    }
    let init_file = join_and_normalize(&base, &format!("{rel_path}/__init__.py"));
    if known_files.contains(&init_file) {
        return Some(init_file);
    }
    None
}

fn resolve_python_absolute(
    from_path: &str,
    module: &str,
    known_files: &BTreeSet<String>,
) -> Option<String> {
    let rel_path = module.replace('.', "/");

    // 1. Try from workspace root
    let root_py = normalize_path(&format!("{rel_path}.py"));
    if known_files.contains(&root_py) {
        return Some(root_py);
    }
    let root_init = normalize_path(&format!("{rel_path}/__init__.py"));
    if known_files.contains(&root_init) {
        return Some(root_init);
    }

    // 2. Try from ancestor directories of `from_path` (handles `src/` or subproject layouts)
    let mut dir = parent_dir(from_path).to_string();
    while !dir.is_empty() {
        let cand_py = join_and_normalize(&dir, &format!("{rel_path}.py"));
        if known_files.contains(&cand_py) {
            return Some(cand_py);
        }
        let cand_init = join_and_normalize(&dir, &format!("{rel_path}/__init__.py"));
        if known_files.contains(&cand_init) {
            return Some(cand_init);
        }
        dir = parent_dir(&dir).to_string();
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_typescript_import_graph_and_ignores_comments() {
        let files = vec![
            (
                "src/index.ts".to_string(),
                r#"
                // import { ignored } from './ghost';
                /*
                 * import { alsoIgnored } from './ghost2';
                 */
                import React from 'react';
                import { helper } from './utils/helper';
                export { format } from './utils/format.js';
                const cfg = require('./config');
                const lazy = import('./lazy');
                "#
                .to_string(),
            ),
            (
                "src/utils/helper.ts".to_string(),
                "import { format } from './format';\nimport { z } from '@scope/pkg/sub';\n"
                    .to_string(),
            ),
            ("src/utils/format.ts".to_string(), "export const format = () => {};".to_string()),
            ("src/config/index.ts".to_string(), "export const cfg = {};".to_string()),
            ("src/lazy.tsx".to_string(), "export default function Lazy() {}".to_string()),
        ];

        let graph = build_import_graph(&files);
        assert_eq!(graph.nodes.len(), 5);
        assert_eq!(
            graph.adjacency["src/index.ts"],
            vec![
                "src/config/index.ts",
                "src/lazy.tsx",
                "src/utils/format.ts",
                "src/utils/helper.ts",
            ]
        );
        assert_eq!(
            graph.external_packages["src/index.ts"],
            vec!["react".to_string()]
        );
        assert_eq!(
            graph.external_packages["src/utils/helper.ts"],
            vec!["@scope/pkg".to_string()]
        );
        assert!(detect_cycles(&graph).is_empty());
    }

    #[test]
    fn builds_rust_import_graph_for_mod_and_use_crate() {
        let files = vec![
            (
                "src/lib.rs".to_string(),
                "pub mod engine;\nmod utils;\nuse serde::Serialize;\n".to_string(),
            ),
            (
                "src/engine/mod.rs".to_string(),
                "use crate::utils::{parse, format};\n// use crate::nonexistent;\n".to_string(),
            ),
            ("src/utils.rs".to_string(), "pub fn parse() {}\npub fn format() {}\n".to_string()),
        ];

        let graph = build_import_graph(&files);
        assert_eq!(
            graph.adjacency["src/lib.rs"],
            vec!["src/engine/mod.rs", "src/utils.rs"]
        );
        assert_eq!(graph.adjacency["src/engine/mod.rs"], vec!["src/utils.rs"]);
        assert_eq!(
            graph.external_packages["src/lib.rs"],
            vec!["serde".to_string()]
        );
    }

    #[test]
    fn builds_python_import_graph_with_relative_and_package_imports() {
        let files = vec![
            (
                "app/main.py".to_string(),
                r#"
"""
import fake_in_docstring
"""
# import also_commented
import os
from .services import auth
from app.models.user import User
"#
                .to_string(),
            ),
            (
                "app/services/auth.py".to_string(),
                "from ..models.user import User\nimport requests\n".to_string(),
            ),
            (
                "app/models/user.py".to_string(),
                "class User:\n    pass\n".to_string(),
            ),
        ];

        let graph = build_import_graph(&files);
        assert_eq!(
            graph.adjacency["app/main.py"],
            vec!["app/models/user.py", "app/services/auth.py"]
        );
        assert_eq!(
            graph.adjacency["app/services/auth.py"],
            vec!["app/models/user.py"]
        );
        assert_eq!(
            graph.external_packages["app/main.py"],
            vec!["os".to_string()]
        );
        assert_eq!(
            graph.external_packages["app/services/auth.py"],
            vec!["requests".to_string()]
        );
    }

    #[test]
    fn detects_cycles_and_reports_error_in_topological_layers() {
        let files = vec![
            ("a.ts".to_string(), "import { b } from './b';".to_string()),
            ("b.ts".to_string(), "import { c } from './c';".to_string()),
            ("c.ts".to_string(), "import { a } from './a';".to_string()),
            ("leaf.ts".to_string(), "export const x = 1;".to_string()),
        ];

        let graph = build_import_graph(&files);
        let cycles = detect_cycles(&graph);
        assert_eq!(cycles, vec![vec!["a.ts", "b.ts", "c.ts"]]);

        let topo = topological_layers(&graph);
        assert_eq!(topo, Err(vec![vec!["a.ts".to_string(), "b.ts".to_string(), "c.ts".to_string()]]));
    }

    #[test]
    fn computes_topological_layers_for_acyclic_graph() {
        let files = vec![
            ("app.ts".to_string(), "import './midA';\nimport './midB';".to_string()),
            ("midA.ts".to_string(), "import './leaf';".to_string()),
            ("midB.ts".to_string(), "import './leaf';".to_string()),
            ("leaf.ts".to_string(), "export const v = 42;".to_string()),
        ];

        let graph = build_import_graph(&files);
        let layers = topological_layers(&graph).expect("graph should be acyclic");
        assert_eq!(
            layers,
            vec![
                vec!["leaf.ts".to_string()],
                vec!["midA.ts".to_string(), "midB.ts".to_string()],
                vec!["app.ts".to_string()],
            ]
        );
    }

    #[test]
    fn computes_blast_radius_with_depth_limit_and_truncation() {
        let files = vec![
            ("leaf.ts".to_string(), "export const v = 1;".to_string()),
            ("mid.ts".to_string(), "import './leaf';".to_string()),
            ("top.ts".to_string(), "import './mid';".to_string()),
            ("unrelated.ts".to_string(), "export const u = 2;".to_string()),
        ];

        let graph = build_import_graph(&files);

        let full = compute_blast_radius(&graph, &["leaf.ts".to_string()], 5);
        assert_eq!(full.direct_dependents, vec!["mid.ts"]);
        assert_eq!(full.total_impacted, 2);
        assert!(!full.truncated);
        assert_eq!(full.impacted[0].depth, 1);
        assert_eq!(full.impacted[1].file, "top.ts");
        assert_eq!(full.impacted[1].depth, 2);
        assert_eq!(full.impacted[1].via.as_deref(), Some("mid.ts"));

        let shallow = compute_blast_radius(&graph, &["leaf.ts".to_string()], 1);
        assert_eq!(shallow.total_impacted, 1);
        assert_eq!(shallow.direct_dependents, vec!["mid.ts"]);
        assert!(shallow.truncated);
    }
}
