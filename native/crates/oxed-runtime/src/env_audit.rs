//! Secret-safe `.env` parser & auditor (`oxed-runtime`).
//! Parses dotenv files, detects duplicate keys and malformed lines, and masks secret-like values.

use oxed_protocol::{EnvEntrySummary, EnvParseResult};
use std::collections::HashSet;

/// Parses a `.env` file body into structured key summaries while masking secret-like values.
pub fn parse_env_file(content: &str) -> EnvParseResult {
    let mut entries = Vec::new();
    let mut seen = HashSet::new();
    let mut duplicate_keys = Vec::new();
    let mut warnings = Vec::new();

    for (idx, raw_line) in content.lines().enumerate() {
        let line_number = idx + 1;
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let body = trimmed.strip_prefix("export ").map(str::trim_start).unwrap_or(trimmed);
        let Some((raw_key, raw_val)) = body.split_once('=') else {
            warnings.push(format!("Line {line_number}: missing '=' assignment"));
            continue;
        };

        let key = raw_key.trim();
        if key.is_empty()
            || !key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_')
        {
            warnings.push(format!("Line {line_number}: invalid key '{key}'"));
            continue;
        }

        if !seen.insert(key.to_string()) && !duplicate_keys.iter().any(|k| k == key) {
            duplicate_keys.push(key.to_string());
        }

        let value = strip_quotes(raw_val.trim());
        let is_secret = looks_like_secret_key(key);
        let preview = if value.is_empty() {
            String::new()
        } else if is_secret {
            "[MASKED]".to_string()
        } else if value.len() > 64 {
            format!("{}…", &value[..64])
        } else {
            value.to_string()
        };

        entries.push(EnvEntrySummary {
            key: key.to_string(),
            line_number,
            has_value: !value.is_empty(),
            is_secret,
            preview,
        });
    }

    EnvParseResult {
        entries,
        duplicate_keys,
        warnings,
    }
}

fn strip_quotes(val: &str) -> &str {
    if val.len() >= 2
        && ((val.starts_with('"') && val.ends_with('"'))
            || (val.starts_with('\'') && val.ends_with('\'')))
    {
        &val[1..val.len() - 1]
    } else {
        val
    }
}

fn looks_like_secret_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    const SENSITIVE: &[&str] = &[
        "SECRET",
        "TOKEN",
        "PASSWORD",
        "PASSWD",
        "API_KEY",
        "APIKEY",
        "PRIVATE_KEY",
        "ACCESS_KEY",
        "AUTH",
        "CREDENTIAL",
        "DATABASE_URL",
        "DSN",
    ];
    SENSITIVE.iter().any(|pat| upper.contains(pat))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_env_masks_secrets_and_flags_duplicates() {
        let sample = "# comment\nAPP_ENV=production\nexport OPENAI_API_KEY=\"sk-secret-123\"\nAPP_ENV=staging\nBADLINE\n";
        let res = parse_env_file(sample);
        assert_eq!(res.entries.len(), 3);
        assert_eq!(res.duplicate_keys, vec!["APP_ENV"]);
        assert_eq!(res.warnings.len(), 1);
        let secret = res.entries.iter().find(|e| e.key == "OPENAI_API_KEY").unwrap();
        assert!(secret.is_secret);
        assert_eq!(secret.preview, "[MASKED]");
    }
}
