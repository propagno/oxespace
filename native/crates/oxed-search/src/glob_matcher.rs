//! Pure-Rust compiled glob and `.gitignore` matcher.
//!
//! Supports:
//! - Globstars (`**`) matching zero or more path segments
//! - Single-segment wildcards (`*`, `?`)
//! - Character classes (`[a-z]`, `[!0-9]`, `[^0-9]`)
//! - Nested brace alternation (`{ts,tsx,rs}`, `{a,{b,c}}`)
//! - `.gitignore` semantics: anchored patterns (`/root`, `a/b`), directory-only
//!   patterns (`dist/`), negation (`!important.log`), and nested `.gitignore`
//!   precedence where deeper directories and later rules override earlier ones.

use serde::{Deserialize, Serialize};

/// Maximum number of expanded patterns produced from brace alternation to guard
/// against combinatorial blow-up on adversarial inputs.
const MAX_BRACE_EXPANSIONS: usize = 256;

/// Outcome of evaluating a path against an [`IgnoreMatcher`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum MatchOutcome {
    /// Path is ignored by the matching rule at `rule_index`.
    Ignored {
        rule_index: usize,
        pattern: String,
        base_dir: String,
    },
    /// Path was explicitly re-included (unignored) by a negated (`!`) rule.
    Whitelisted {
        rule_index: usize,
        pattern: String,
        base_dir: String,
    },
    /// No rule matched the path.
    Unmatched,
}

impl MatchOutcome {
    /// Returns `true` if the path is ignored.
    pub fn is_ignored(&self) -> bool {
        matches!(self, Self::Ignored { .. })
    }

    /// Returns `true` if the path was explicitly whitelisted by a negation rule.
    pub fn is_whitelisted(&self) -> bool {
        matches!(self, Self::Whitelisted { .. })
    }

    /// Returns `true` if any rule matched (either ignored or whitelisted).
    pub fn is_matched(&self) -> bool {
        !matches!(self, Self::Unmatched)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Atom {
    Literal(char),
    AnyChar,
    AnySeq,
    CharClass {
        negated: bool,
        ranges: Vec<(char, char)>,
        singles: Vec<char>,
    },
}

impl Atom {
    fn matches_char(&self, ch: char, case_insensitive: bool) -> bool {
        match self {
            Self::Literal(expected) => chars_eq(*expected, ch, case_insensitive),
            Self::AnyChar => true,
            Self::AnySeq => true,
            Self::CharClass {
                negated,
                ranges,
                singles,
            } => {
                let target = if case_insensitive {
                    ch.to_ascii_lowercase()
                } else {
                    ch
                };
                let mut hit = singles.iter().any(|&c| {
                    let cmp = if case_insensitive {
                        c.to_ascii_lowercase()
                    } else {
                        c
                    };
                    cmp == target
                });
                if !hit {
                    hit = ranges.iter().any(|&(start, end)| {
                        let s = if case_insensitive {
                            start.to_ascii_lowercase()
                        } else {
                            start
                        };
                        let e = if case_insensitive {
                            end.to_ascii_lowercase()
                        } else {
                            end
                        };
                        target >= s && target <= e
                    });
                }
                if *negated {
                    !hit
                } else {
                    hit
                }
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SegmentPattern {
    GlobStar,
    Tokens(Vec<Atom>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CompiledBranch {
    segments: Vec<SegmentPattern>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GlobPatternRepr {
    raw: String,
    #[serde(default)]
    case_insensitive: bool,
}

impl From<GlobPatternRepr> for GlobPattern {
    fn from(repr: GlobPatternRepr) -> Self {
        Self::with_options(&repr.raw, repr.case_insensitive)
    }
}

/// A compiled pure-Rust glob pattern supporting `**`, `*`, `?`, `[a-z]`/`[!0-9]`,
/// and `{a,b}` brace alternation.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", from = "GlobPatternRepr")]
pub struct GlobPattern {
    raw: String,
    case_insensitive: bool,
    #[serde(skip)]
    branches: Vec<CompiledBranch>,
}

impl GlobPattern {
    /// Compiles a case-sensitive glob pattern.
    pub fn new(pattern: &str) -> Self {
        Self::with_options(pattern, false)
    }

    /// Compiles a glob pattern with configurable case sensitivity.
    pub fn with_options(pattern: &str, case_insensitive: bool) -> Self {
        let normalized = normalize_glob_separators(pattern);
        let expanded = expand_braces(&normalized, MAX_BRACE_EXPANSIONS);
        let branches = expanded
            .into_iter()
            .map(|branch| compile_branch(&branch))
            .collect();
        Self {
            raw: pattern.to_string(),
            case_insensitive,
            branches,
        }
    }

    /// Returns the original raw pattern string.
    pub fn raw(&self) -> &str {
        &self.raw
    }

    /// Returns whether matching is case-insensitive.
    pub fn is_case_insensitive(&self) -> bool {
        self.case_insensitive
    }

    /// Tests whether `path` matches this compiled glob pattern.
    ///
    /// Both `/` and `\` separators are accepted and normalized.
    pub fn is_match(&self, path: &str) -> bool {
        let norm = normalize_rel_path(path);
        let path_segments: Vec<&str> = if norm.is_empty() {
            Vec::new()
        } else {
            norm.split('/').collect()
        };

        self.branches
            .iter()
            .any(|branch| match_segments(&branch.segments, &path_segments, self.case_insensitive))
    }
}

/// A single parsed `.gitignore` rule scoped to a base directory.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IgnoreRule {
    /// Original line as written in `.gitignore`.
    pub raw: String,
    /// Normalized pattern text (without leading `!`, leading `/`, or trailing `/`).
    pub pattern_text: String,
    /// Directory scope where this rule was defined (`""` for repository root).
    pub base_dir: String,
    /// `true` if the rule begins with `!` (re-includes a previously ignored path).
    pub negated: bool,
    /// `true` if the rule ends with `/` (matches directories only).
    pub dir_only: bool,
    /// `true` if anchored to `base_dir` (leading `/` or interior `/`).
    pub anchored: bool,
    /// Compiled matcher used against paths relative to `base_dir`.
    pub glob: GlobPattern,
}

impl IgnoreRule {
    /// Parses a single `.gitignore` line scoped to `base_dir`.
    ///
    /// Returns `None` for blank lines and comment lines (`# ...`).
    pub fn parse(base_dir: &str, line: &str) -> Option<Self> {
        let trimmed_line = strip_trailing_unescaped_spaces(line.trim_end_matches(['\r', '\n']));
        if trimmed_line.is_empty() {
            return None;
        }
        if trimmed_line.starts_with('#') {
            return None;
        }

        let mut body = trimmed_line.as_str();
        let mut negated = false;

        if let Some(rest) = body.strip_prefix('!') {
            negated = true;
            body = rest;
        } else if let Some(rest) = body.strip_prefix("\\#") {
            let unescaped = format!("#{}", rest);
            return Self::build_rule(base_dir, line, &unescaped, false);
        } else if let Some(rest) = body.strip_prefix("\\!") {
            let unescaped = format!("!{}", rest);
            return Self::build_rule(base_dir, line, &unescaped, false);
        }

        Self::build_rule(base_dir, line, body, negated)
    }

    fn build_rule(base_dir: &str, raw: &str, body: &str, negated: bool) -> Option<Self> {
        if body.is_empty() {
            return None;
        }

        let norm_body = normalize_glob_separators(body);
        let dir_only = norm_body.ends_with('/');
        let without_trailing = norm_body.trim_end_matches('/');
        if without_trailing.is_empty() {
            return None;
        }

        let had_leading_slash = without_trailing.starts_with('/');
        let pattern_text = without_trailing.trim_start_matches('/').to_string();
        if pattern_text.is_empty() {
            return None;
        }

        let anchored = had_leading_slash || pattern_text.contains('/');
        let compiled_pattern = if anchored {
            pattern_text.clone()
        } else {
            format!("**/{}", pattern_text)
        };

        let norm_base = normalize_rel_path(base_dir);
        Some(Self {
            raw: raw.to_string(),
            pattern_text,
            base_dir: norm_base,
            negated,
            dir_only,
            anchored,
            glob: GlobPattern::new(&compiled_pattern),
        })
    }

    /// Returns `true` if this rule matches the exact candidate `rel_path` (with `is_dir`).
    pub fn matches_path(&self, path: &str, is_dir: bool) -> bool {
        if self.dir_only && !is_dir {
            return false;
        }
        let norm_path = normalize_rel_path(path);
        let scoped = match strip_base_dir(&norm_path, &self.base_dir) {
            Some(rel) if !rel.is_empty() => rel,
            _ => return false,
        };
        self.glob.is_match(scoped)
    }
}

/// Multi-file `.gitignore` matcher with nested directory scoping and last-match-wins precedence.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct IgnoreMatcher {
    rules: Vec<IgnoreRule>,
}

impl IgnoreMatcher {
    /// Creates an empty [`IgnoreMatcher`].
    pub fn new() -> Self {
        Self { rules: Vec::new() }
    }

    /// Creates an [`IgnoreMatcher`] populated with root-level `.gitignore` content.
    pub fn from_gitignore(content: &str) -> Self {
        let mut matcher = Self::new();
        matcher.add_gitignore("", content);
        matcher
    }

    /// Parses and adds all rules from a `.gitignore` file rooted at `base_dir`.
    ///
    /// Deeper `base_dir` rules are automatically ordered after shallower parent
    /// rules so nested `.gitignore` files always take precedence regardless of
    /// registration order. Within the same `base_dir`, later lines override
    /// earlier lines.
    pub fn add_gitignore(&mut self, base_dir: &str, content: &str) -> usize {
        let mut added = 0usize;
        for line in content.lines() {
            if let Some(rule) = IgnoreRule::parse(base_dir, line) {
                self.rules.push(rule);
                added += 1;
            }
        }
        if added > 0 {
            self.sort_by_scope_depth();
        }
        added
    }

    /// Parses and adds a single `.gitignore` rule line scoped to `base_dir`.
    pub fn add_rule(&mut self, base_dir: &str, line: &str) -> bool {
        if let Some(rule) = IgnoreRule::parse(base_dir, line) {
            self.rules.push(rule);
            self.sort_by_scope_depth();
            true
        } else {
            false
        }
    }

    /// Returns all active compiled rules in evaluation precedence order.
    pub fn rules(&self) -> &[IgnoreRule] {
        &self.rules
    }

    /// Evaluates `path` (and its ancestor directories) against all applicable rules.
    ///
    /// Follows gitignore top-down directory traversal semantics: if any ancestor
    /// directory of `path` evaluates to [`MatchOutcome::Ignored`], `path` itself
    /// is immediately ignored by that ancestor rule. Otherwise, the last rule
    /// matching `path` determines the outcome.
    pub fn evaluate(&self, path: &str, is_dir: bool) -> MatchOutcome {
        let norm_path = normalize_rel_path(path);
        if norm_path.is_empty() {
            return MatchOutcome::Unmatched;
        }

        // 1. Check each ancestor directory top-down.
        let mut slash_idx = 0usize;
        while let Some(pos) = norm_path[slash_idx..].find('/') {
            let ancestor_end = slash_idx + pos;
            let ancestor = &norm_path[..ancestor_end];
            let ancestor_outcome = self.evaluate_exact(ancestor, true);
            if ancestor_outcome.is_ignored() {
                return ancestor_outcome;
            }
            slash_idx = ancestor_end + 1;
        }

        // 2. Check the target path itself.
        self.evaluate_exact(&norm_path, is_dir)
    }

    /// Convenience wrapper returning `true` if `path` is ignored.
    pub fn is_ignored(&self, path: &str, is_dir: bool) -> bool {
        self.evaluate(path, is_dir).is_ignored()
    }

    /// Filters a slice of `(path, is_dir)` pairs, returning only non-ignored paths.
    pub fn filter_paths<'a>(&self, paths: &'a [(&'a str, bool)]) -> Vec<&'a str> {
        paths
            .iter()
            .filter(|&&(p, is_dir)| !self.is_ignored(p, is_dir))
            .map(|&(p, _)| p)
            .collect()
    }

    fn evaluate_exact(&self, norm_path: &str, is_dir: bool) -> MatchOutcome {
        let mut outcome = MatchOutcome::Unmatched;
        for (idx, rule) in self.rules.iter().enumerate() {
            if rule.matches_path(norm_path, is_dir) {
                outcome = if rule.negated {
                    MatchOutcome::Whitelisted {
                        rule_index: idx,
                        pattern: rule.raw.clone(),
                        base_dir: rule.base_dir.clone(),
                    }
                } else {
                    MatchOutcome::Ignored {
                        rule_index: idx,
                        pattern: rule.raw.clone(),
                        base_dir: rule.base_dir.clone(),
                    }
                };
            }
        }
        outcome
    }

    fn sort_by_scope_depth(&mut self) {
        // Stable sort preserves line/insertion order within identical depths.
        self.rules.sort_by_key(|rule| dir_depth(&rule.base_dir));
    }
}

fn dir_depth(base_dir: &str) -> usize {
    if base_dir.is_empty() {
        0
    } else {
        base_dir.split('/').count()
    }
}

fn strip_base_dir<'a>(norm_path: &'a str, base_dir: &str) -> Option<&'a str> {
    if base_dir.is_empty() {
        return Some(norm_path);
    }
    let rest = norm_path.strip_prefix(base_dir)?;
    rest.strip_prefix('/')
}

fn normalize_rel_path(path: &str) -> String {
    let replaced = path.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for seg in replaced.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        parts.push(seg);
    }
    parts.join("/")
}

fn normalize_glob_separators(pattern: &str) -> String {
    let mut out = String::with_capacity(pattern.len());
    let mut chars = pattern.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            // Preserve escape sequences for glob metacharacters and spaces.
            if let Some(&next) = chars.peek() {
                if matches!(
                    next,
                    '*' | '?' | '[' | ']' | '{' | '}' | ',' | '!' | '#' | ' ' | '\\'
                ) {
                    out.push('\\');
                    out.push(next);
                    chars.next();
                    continue;
                }
            }
            out.push('/');
        } else {
            out.push(ch);
        }
    }
    out
}

fn strip_trailing_unescaped_spaces(line: &str) -> String {
    let bytes = line.as_bytes();
    let mut end = bytes.len();
    while end > 0 && bytes[end - 1] == b' ' {
        // Count preceding backslashes.
        let mut backslashes = 0usize;
        let mut idx = end - 1;
        while idx > 0 && bytes[idx - 1] == b'\\' {
            backslashes += 1;
            idx -= 1;
        }
        if backslashes % 2 == 1 {
            // Space is escaped; stop stripping.
            break;
        }
        end -= 1;
    }
    line[..end].to_string()
}

fn chars_eq(a: char, b: char, case_insensitive: bool) -> bool {
    if case_insensitive {
        a.to_ascii_lowercase() == b.to_ascii_lowercase()
    } else {
        a == b
    }
}

/// Expands brace alternations like `src/{a,b}/*.{ts,tsx}` into concrete patterns.
fn expand_braces(pattern: &str, max_expansions: usize) -> Vec<String> {
    let mut results = vec![pattern.to_string()];
    let mut idx = 0usize;

    while idx < results.len() {
        let current = results[idx].clone();
        if let Some((open_pos, close_pos, options)) = find_first_brace_group(&current) {
            let prefix = &current[..open_pos];
            let suffix = &current[close_pos + 1..];
            let mut expanded_here = Vec::with_capacity(options.len());
            for opt in options {
                expanded_here.push(format!("{}{}{}", prefix, opt, suffix));
            }
            if results.len() - 1 + expanded_here.len() <= max_expansions {
                results.splice(idx..=idx, expanded_here);
                // Re-examine `idx` in case of nested or subsequent brace groups.
                continue;
            }
        }
        idx += 1;
    }

    results
}

/// Finds the first valid top-level `{a,b}` group (containing at least one unescaped comma).
fn find_first_brace_group(s: &str) -> Option<(usize, usize, Vec<String>)> {
    let chars: Vec<(usize, char)> = s.char_indices().collect();
    let mut i = 0usize;

    while i < chars.len() {
        let (byte_pos, ch) = chars[i];
        if ch == '\\' {
            i += 2;
            continue;
        }
        if ch == '{' {
            let mut depth = 1usize;
            let mut j = i + 1;
            let mut options = Vec::new();
            let mut option_start = byte_pos + 1;
            let mut found_comma = false;

            while j < chars.len() {
                let (j_byte, j_ch) = chars[j];
                if j_ch == '\\' {
                    j += 2;
                    continue;
                }
                match j_ch {
                    '{' => depth += 1,
                    '}' => {
                        depth -= 1;
                        if depth == 0 {
                            if found_comma {
                                options.push(s[option_start..j_byte].to_string());
                                return Some((byte_pos, j_byte, options));
                            }
                            break;
                        }
                    }
                    ',' if depth == 1 => {
                        found_comma = true;
                        options.push(s[option_start..j_byte].to_string());
                        option_start = j_byte + 1;
                    }
                    _ => {}
                }
                j += 1;
            }
        }
        i += 1;
    }

    None
}

fn compile_branch(pattern: &str) -> CompiledBranch {
    let mut segments = Vec::new();
    for raw_seg in pattern.split('/') {
        if raw_seg.is_empty() {
            continue;
        }
        if raw_seg == "**" {
            // Collapse consecutive `**` segments into one.
            if !matches!(segments.last(), Some(SegmentPattern::GlobStar)) {
                segments.push(SegmentPattern::GlobStar);
            }
        } else {
            segments.push(SegmentPattern::Tokens(compile_segment_atoms(raw_seg)));
        }
    }
    CompiledBranch { segments }
}

fn compile_segment_atoms(segment: &str) -> Vec<Atom> {
    let chars: Vec<char> = segment.chars().collect();
    let mut atoms = Vec::new();
    let mut i = 0usize;

    while i < chars.len() {
        match chars[i] {
            '\\' => {
                if i + 1 < chars.len() {
                    atoms.push(Atom::Literal(chars[i + 1]));
                    i += 2;
                } else {
                    atoms.push(Atom::Literal('\\'));
                    i += 1;
                }
            }
            '*' => {
                if !matches!(atoms.last(), Some(Atom::AnySeq)) {
                    atoms.push(Atom::AnySeq);
                }
                i += 1;
            }
            '?' => {
                atoms.push(Atom::AnyChar);
                i += 1;
            }
            '[' => {
                if let Some((atom, next_idx)) = parse_char_class(&chars, i) {
                    atoms.push(atom);
                    i = next_idx;
                } else {
                    atoms.push(Atom::Literal('['));
                    i += 1;
                }
            }
            c => {
                atoms.push(Atom::Literal(c));
                i += 1;
            }
        }
    }

    atoms
}

fn parse_char_class(chars: &[char], open_idx: usize) -> Option<(Atom, usize)> {
    let mut i = open_idx + 1;
    if i >= chars.len() {
        return None;
    }

    let negated = if chars[i] == '!' || chars[i] == '^' {
        i += 1;
        true
    } else {
        false
    };

    let mut ranges = Vec::new();
    let mut singles = Vec::new();
    let mut first = true;

    while i < chars.len() {
        if chars[i] == ']' && !first {
            return Some((
                Atom::CharClass {
                    negated,
                    ranges,
                    singles,
                },
                i + 1,
            ));
        }
        first = false;

        let start_char = if chars[i] == '\\' && i + 1 < chars.len() {
            i += 1;
            let c = chars[i];
            i += 1;
            c
        } else {
            let c = chars[i];
            i += 1;
            c
        };

        // Check for range `a-z` where `-` is not immediately followed by `]`.
        if i + 1 < chars.len() && chars[i] == '-' && chars[i + 1] != ']' {
            i += 1; // skip '-'
            let end_char = if chars[i] == '\\' && i + 1 < chars.len() {
                i += 1;
                let c = chars[i];
                i += 1;
                c
            } else {
                let c = chars[i];
                i += 1;
                c
            };
            if start_char <= end_char {
                ranges.push((start_char, end_char));
            } else {
                ranges.push((end_char, start_char));
            }
        } else {
            singles.push(start_char);
        }
    }

    None
}

/// Dynamic-programming matcher over path segments (immune to exponential backtracking).
fn match_segments(
    pat_segs: &[SegmentPattern],
    path_segs: &[&str],
    case_insensitive: bool,
) -> bool {
    let p_len = pat_segs.len();
    let s_len = path_segs.len();
    let mut dp = vec![vec![false; s_len + 1]; p_len + 1];
    dp[0][0] = true;

    for pi in 1..=p_len {
        if matches!(pat_segs[pi - 1], SegmentPattern::GlobStar) {
            dp[pi][0] = dp[pi - 1][0];
        }
    }

    for pi in 1..=p_len {
        for si in 1..=s_len {
            match &pat_segs[pi - 1] {
                SegmentPattern::GlobStar => {
                    // Match zero segments (`dp[pi - 1][si]`) or consume one segment (`dp[pi][si - 1]`).
                    dp[pi][si] = dp[pi - 1][si] || dp[pi][si - 1];
                }
                SegmentPattern::Tokens(atoms) => {
                    if dp[pi - 1][si - 1]
                        && match_atoms(atoms, path_segs[si - 1], case_insensitive)
                    {
                        dp[pi][si] = true;
                    }
                }
            }
        }
    }

    dp[p_len][s_len]
}

/// Dynamic-programming matcher within a single path segment (immune to ReDoS).
fn match_atoms(atoms: &[Atom], text: &str, case_insensitive: bool) -> bool {
    let chars: Vec<char> = text.chars().collect();
    let a_len = atoms.len();
    let c_len = chars.len();
    let mut dp = vec![vec![false; c_len + 1]; a_len + 1];
    dp[0][0] = true;

    for ai in 1..=a_len {
        if matches!(atoms[ai - 1], Atom::AnySeq) {
            dp[ai][0] = dp[ai - 1][0];
        }
    }

    for ai in 1..=a_len {
        for ci in 1..=c_len {
            match &atoms[ai - 1] {
                Atom::AnySeq => {
                    dp[ai][ci] = dp[ai - 1][ci] || dp[ai][ci - 1];
                }
                atom => {
                    if dp[ai - 1][ci - 1] && atom.matches_char(chars[ci - 1], case_insensitive) {
                        dp[ai][ci] = true;
                    }
                }
            }
        }
    }

    dp[a_len][c_len]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glob_star_and_wildcards() {
        let pat = GlobPattern::new("src/**/*.rs");
        assert!(pat.is_match("src/lib.rs"));
        assert!(pat.is_match("src/a/b/c.rs"));
        assert!(!pat.is_match("tests/lib.rs"));
        assert!(!pat.is_match("src/lib.ts"));

        let single = GlobPattern::new("src/?.rs");
        assert!(single.is_match("src/a.rs"));
        assert!(!single.is_match("src/ab.rs"));
        assert!(!single.is_match("src/a/b.rs"));

        let leading = GlobPattern::new("**/Cargo.toml");
        assert!(leading.is_match("Cargo.toml"));
        assert!(leading.is_match("native/crates/oxed-search/Cargo.toml"));
        assert!(!leading.is_match("Cargo.toml.bak"));
    }

    #[test]
    fn glob_character_classes_and_negation() {
        let alpha = GlobPattern::new("file_[a-z]_[0-9].txt");
        assert!(alpha.is_match("file_a_0.txt"));
        assert!(alpha.is_match("file_z_9.txt"));
        assert!(!alpha.is_match("file_A_0.txt"));
        assert!(!alpha.is_match("file_a_x.txt"));

        let negated = GlobPattern::new("log_[!0-9].txt");
        assert!(negated.is_match("log_a.txt"));
        assert!(negated.is_match("log_-.txt"));
        assert!(!negated.is_match("log_5.txt"));

        let caret_neg = GlobPattern::new("log_[^a-c].txt");
        assert!(caret_neg.is_match("log_d.txt"));
        assert!(!caret_neg.is_match("log_b.txt"));
    }

    #[test]
    fn glob_brace_alternation_and_nesting() {
        let ext = GlobPattern::new("src/**/*.{ts,tsx,rs}");
        assert!(ext.is_match("src/index.ts"));
        assert!(ext.is_match("src/components/App.tsx"));
        assert!(ext.is_match("src/native/lib.rs"));
        assert!(!ext.is_match("src/index.js"));

        let nested = GlobPattern::new("{packages,apps}/{web,{api,worker}}/*.{ts,rs}");
        assert!(nested.is_match("packages/web/index.ts"));
        assert!(nested.is_match("apps/api/main.rs"));
        assert!(nested.is_match("apps/worker/job.ts"));
        assert!(!nested.is_match("libs/web/index.ts"));
    }

    #[test]
    fn glob_case_insensitivity_and_serde_roundtrip() {
        let pat = GlobPattern::with_options("README.{md,txt}", true);
        assert!(pat.is_match("readme.MD"));
        assert!(pat.is_match("README.txt"));

        let json = serde_json::to_string(&pat).expect("serialize GlobPattern");
        let restored: GlobPattern = serde_json::from_str(&json).expect("deserialize GlobPattern");
        assert_eq!(pat, restored);
        assert!(restored.is_match("readme.md"));
        assert!(!restored.is_match("readme.rs"));
    }

    #[test]
    fn gitignore_anchored_dir_only_and_negation() {
        let gitignore = r#"
# Comments and blank lines are skipped
*.log
!important.log
/root-only.txt
dist/
"#;
        let matcher = IgnoreMatcher::from_gitignore(gitignore);

        // Unanchored wildcard + negation (last matching rule wins).
        assert!(matcher.is_ignored("debug.log", false));
        assert!(matcher.is_ignored("nested/debug.log", false));
        let important = matcher.evaluate("important.log", false);
        assert!(important.is_whitelisted());
        assert!(!important.is_ignored());
        assert!(matcher.evaluate("nested/important.log", false).is_whitelisted());

        // Anchored `/root-only.txt` only matches at root.
        assert!(matcher.is_ignored("root-only.txt", false));
        assert!(!matcher.is_ignored("sub/root-only.txt", false));

        // Directory-only `dist/` ignores directories and their contents, not files named `dist`.
        assert!(matcher.is_ignored("dist", true));
        assert!(!matcher.is_ignored("dist", false));
        assert!(matcher.is_ignored("dist/bundle.js", false));
        assert!(matcher.is_ignored("packages/web/dist/app.js", false));
    }

    #[test]
    fn nested_gitignore_precedence_and_scoping() {
        let mut matcher = IgnoreMatcher::new();
        // Register nested `.gitignore` BEFORE root `.gitignore` to verify depth precedence
        // is independent of registration order.
        matcher.add_gitignore("packages/web", "!important.log\n*.snap\n");
        matcher.add_gitignore("packages/web/e2e", "important.log\n");
        matcher.add_gitignore("", "*.log\n!packages/web/keep.snap\n");

        // Root `*.log` ignores logs outside `packages/web`.
        assert!(matcher.is_ignored("app.log", false));
        assert!(matcher.is_ignored("packages/api/important.log", false));

        // `packages/web/.gitignore` unignores `important.log` inside `packages/web/`.
        let web_imp = matcher.evaluate("packages/web/important.log", false);
        assert!(web_imp.is_whitelisted());
        assert_eq!(
            web_imp,
            MatchOutcome::Whitelisted {
                rule_index: 2,
                pattern: "!important.log".to_string(),
                base_dir: "packages/web".to_string(),
            }
        );

        // `packages/web/e2e/.gitignore` re-ignores `important.log` inside `packages/web/e2e/`.
        let e2e_imp = matcher.evaluate("packages/web/e2e/important.log", false);
        assert!(e2e_imp.is_ignored());

        // `packages/web/.gitignore` `*.snap` overrides root `!packages/web/keep.snap`
        // because deeper `.gitignore` takes precedence over root.
        assert!(matcher.is_ignored("packages/web/keep.snap", false));

        // Scoping: `packages/web`'s `*.snap` must NOT affect `packages/web2`.
        assert!(!matcher.is_ignored("packages/web2/test.snap", false));
    }

    #[test]
    fn gitignore_whitelist_subdir_under_star() {
        let gitignore = r#"
*
!src/
!src/*.rs
"#;
        let matcher = IgnoreMatcher::from_gitignore(gitignore);
        assert!(!matcher.is_ignored("src", true));
        assert!(!matcher.is_ignored("src/main.rs", false));
        assert!(matcher.is_ignored("src/notes.txt", false));
        assert!(matcher.is_ignored("README.md", false));
    }

    #[test]
    fn filter_paths_and_windows_separators() {
        let matcher = IgnoreMatcher::from_gitignore("target/\n*.tmp\n");
        let inputs = [
            ("src\\main.rs", false),
            ("target\\debug\\app.exe", false),
            ("cache\\session.tmp", false),
            ("Cargo.toml", false),
        ];
        let kept = matcher.filter_paths(&inputs);
        assert_eq!(kept, vec!["src\\main.rs", "Cargo.toml"]);
    }
}
