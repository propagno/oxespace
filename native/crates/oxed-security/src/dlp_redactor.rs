//! High-speed single-pass DLP (Data Loss Prevention) redaction engine (`oxed-security`).
//! Masks secrets, bearer tokens, JWTs, PEM private key blocks, cloud/AI/payment provider keys,
//! database connection string passwords, sensitive environment assignments, and sensitive JSON fields
//! while preserving document structure.

use regex::Regex;
use std::collections::BTreeSet;
use std::fmt;
use std::sync::OnceLock;

/// Configuration options controlling DLP redaction behavior.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedactOptions {
    /// Replacement mask string (defaults to `"[REDACTED]"`).
    pub mask: String,
    /// Optional number of leading characters to keep on standalone secret tokens (defaults to `0`).
    pub preserve_prefix_len: usize,
    /// Redact PEM private key blocks.
    pub redact_pem_blocks: bool,
    /// Redact passwords inside database connection URIs.
    pub redact_connection_strings: bool,
    /// Redact HTTP Bearer tokens.
    pub redact_bearer_tokens: bool,
    /// Redact JWTs (`eyJ...`).
    pub redact_jwt: bool,
    /// Redact provider API keys (AWS, GCP, GitHub, OpenAI, Anthropic, Stripe, Slack).
    pub redact_provider_keys: bool,
    /// Redact sensitive environment variable assignments (`*_API_KEY=...`, etc.).
    pub redact_env_assignments: bool,
    /// Additional JSON key names (case-insensitive) to treat as sensitive.
    pub extra_sensitive_json_keys: Vec<String>,
}

impl Default for RedactOptions {
    fn default() -> Self {
        Self {
            mask: "[REDACTED]".to_string(),
            preserve_prefix_len: 0,
            redact_pem_blocks: true,
            redact_connection_strings: true,
            redact_bearer_tokens: true,
            redact_jwt: true,
            redact_provider_keys: true,
            redact_env_assignments: true,
            extra_sensitive_json_keys: Vec::new(),
        }
    }
}

/// Output of [`redact_sensitive_text`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedactResult {
    /// Redacted text with original structure preserved.
    pub redacted: String,
    /// Total number of redactions performed.
    pub redaction_count: usize,
    /// Sorted, deduplicated list of secret categories detected.
    pub categories: Vec<String>,
}

/// Single-pass combined regex covering all DLP secret classes in priority order.
/// Leftmost-first alternation ensures structural wrappers (PEM, DB URI, Bearer, env assignments)
/// and specific provider prefixes are matched cleanly in one linear scan.
fn combined_dlp_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let pattern = concat!(
            r"(?P<pem>(?s:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----))",
            r"|(?P<db_full>\b(?P<db_scheme>postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?|amqp(?:s)?|mssql|sqlserver)://(?P<db_user>[^:@/\s\x22'`]*):(?P<db_pass>[^@/\s\x22'`]+)@)",
            r"|(?P<bearer_full>(?P<bearer_prefix>(?i:\bBearer)\s+)(?P<bearer_val>[A-Za-z0-9._\-~+/]{16,}=*))",
            r"|(?P<jwt>\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b)",
            r"|(?P<anthropic>\bsk-ant-[A-Za-z0-9_-]{20,}\b)",
            r"|(?P<openai>\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b)",
            r"|(?P<stripe>\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b)",
            r"|(?P<github>\b(?:(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{22,})\b)",
            r"|(?P<aws>\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b)",
            r"|(?P<gcp>\bAIza[0-9A-Za-z_-]{30,45}\b)",
            r"|(?P<slack>\bxox[baprs]-[0-9A-Za-z-]{16,}\b)",
            r"|(?P<env_full>(?m:(?P<env_prefix>(?:^|[\s;])(?:export\s+)?(?i:(?:[A-Za-z_][A-Za-z0-9_]*_)?(?:API_KEY|SECRET(?:_KEY)?|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|ACCESS_KEY|CLIENT_SECRET|AUTH_KEY))\s*=\s*)(?P<env_val>\x22[^\x22\r\n]*\x22|'[^'\r\n]*'|[^\s\x22'`;#]+)))"
        );
        Regex::new(pattern).expect("compiled DLP regex must be valid")
    })
}

fn format_masked_token(matched: &str, options: &RedactOptions) -> String {
    if options.preserve_prefix_len > 0 && matched.len() > options.preserve_prefix_len + 4 {
        let prefix: String = matched.chars().take(options.preserve_prefix_len).collect();
        format!("{prefix}...{}", options.mask)
    } else {
        options.mask.clone()
    }
}

/// Performs a single-pass DLP redaction over `input`, returning redacted text, count, and categories.
pub fn redact_sensitive_text(input: &str, options: &RedactOptions) -> RedactResult {
    if input.is_empty() {
        return RedactResult {
            redacted: String::new(),
            redaction_count: 0,
            categories: Vec::new(),
        };
    }

    let mut out = String::with_capacity(input.len());
    let mut last_end = 0usize;
    let mut redaction_count = 0usize;
    let mut categories: BTreeSet<&'static str> = BTreeSet::new();

    for caps in combined_dlp_re().captures_iter(input) {
        let full = match caps.get(0) {
            Some(m) => m,
            None => continue,
        };
        out.push_str(&input[last_end..full.start()]);

        if caps.name("pem").is_some() {
            if options.redact_pem_blocks {
                out.push_str(&options.mask);
                redaction_count += 1;
                categories.insert("pem_private_key");
            } else {
                out.push_str(full.as_str());
            }
        } else if caps.name("db_full").is_some() {
            let scheme = caps.name("db_scheme").map(|m| m.as_str()).unwrap_or("");
            let user = caps.name("db_user").map(|m| m.as_str()).unwrap_or("");
            let pass = caps.name("db_pass").map(|m| m.as_str()).unwrap_or("");
            if options.redact_connection_strings && pass != options.mask && pass != "[REDACTED]" {
                out.push_str(scheme);
                out.push_str("://");
                out.push_str(user);
                out.push(':');
                out.push_str(&options.mask);
                out.push('@');
                redaction_count += 1;
                categories.insert("db_connection_string");
            } else {
                out.push_str(full.as_str());
            }
        } else if caps.name("bearer_full").is_some() {
            let prefix = caps.name("bearer_prefix").map(|m| m.as_str()).unwrap_or("Bearer ");
            let val = caps.name("bearer_val").map(|m| m.as_str()).unwrap_or("");
            if options.redact_bearer_tokens && val != options.mask {
                out.push_str(prefix);
                out.push_str(&format_masked_token(val, options));
                redaction_count += 1;
                categories.insert("bearer_token");
            } else {
                out.push_str(full.as_str());
            }
        } else if let Some(m) = caps.name("jwt") {
            if options.redact_jwt {
                out.push_str(&format_masked_token(m.as_str(), options));
                redaction_count += 1;
                categories.insert("jwt");
            } else {
                out.push_str(full.as_str());
            }
        } else if let Some(m) = caps.name("anthropic") {
            if options.redact_provider_keys {
                out.push_str(&format_masked_token(m.as_str(), options));
                redaction_count += 1;
                categories.insert("anthropic_key");
            } else {
                out.push_str(full.as_str());
            }
        } else if let Some(m) = caps.name("openai") {
            if options.redact_provider_keys {
                out.push_str(&format_masked_token(m.as_str(), options));
                redaction_count += 1;
                categories.insert("openai_key");
            } else {
                out.push_str(full.as_str());
            }
        } else if let Some(m) = caps.name("stripe") {
            if options.redact_provider_keys {
                out.push_str(&format_masked_token(m.as_str(), options));
                redaction_count += 1;
                categories.insert("stripe_key");
            } else {
                out.push_str(full.as_str());
            }
        } else if let Some(m) = caps.name("github") {
            if options.redact_provider_keys {
                out.push_str(&format_masked_token(m.as_str(), options));
                redaction_count += 1;
                categories.insert("github_token");
            } else {
                out.push_str(full.as_str());
            }
        } else if let Some(m) = caps.name("aws") {
            if options.redact_provider_keys {
                out.push_str(&format_masked_token(m.as_str(), options));
                redaction_count += 1;
                categories.insert("aws_access_key");
            } else {
                out.push_str(full.as_str());
            }
        } else if let Some(m) = caps.name("gcp") {
            if options.redact_provider_keys {
                out.push_str(&format_masked_token(m.as_str(), options));
                redaction_count += 1;
                categories.insert("gcp_api_key");
            } else {
                out.push_str(full.as_str());
            }
        } else if let Some(m) = caps.name("slack") {
            if options.redact_provider_keys {
                out.push_str(&format_masked_token(m.as_str(), options));
                redaction_count += 1;
                categories.insert("slack_token");
            } else {
                out.push_str(full.as_str());
            }
        } else if caps.name("env_full").is_some() {
            let prefix = caps.name("env_prefix").map(|m| m.as_str()).unwrap_or("");
            let raw_val = caps.name("env_val").map(|m| m.as_str()).unwrap_or("");
            let (quote, inner) = if raw_val.len() >= 2
                && ((raw_val.starts_with('"') && raw_val.ends_with('"'))
                    || (raw_val.starts_with('\'') && raw_val.ends_with('\'')))
            {
                (Some(raw_val.as_bytes()[0] as char), &raw_val[1..raw_val.len() - 1])
            } else {
                (None, raw_val)
            };

            let should_skip = !options.redact_env_assignments
                || inner.is_empty()
                || inner == options.mask
                || inner == "[REDACTED]"
                || inner.starts_with('$');

            if should_skip {
                out.push_str(full.as_str());
            } else {
                out.push_str(prefix);
                if let Some(q) = quote {
                    out.push(q);
                    out.push_str(&options.mask);
                    out.push(q);
                } else {
                    out.push_str(&options.mask);
                }
                redaction_count += 1;
                categories.insert("env_secret");
            }
        } else {
            out.push_str(full.as_str());
        }

        last_end = full.end();
    }

    out.push_str(&input[last_end..]);

    RedactResult {
        redacted: out,
        redaction_count,
        categories: categories.into_iter().map(String::from).collect(),
    }
}

/// Zero-dependency JSON AST used by [`redact_json_value`] and [`redact_json_str`].
#[derive(Debug, Clone, PartialEq)]
pub enum JsonValue {
    Null,
    Bool(bool),
    Number(String),
    String(String),
    Array(Vec<JsonValue>),
    Object(Vec<(String, JsonValue)>),
}

impl JsonValue {
    /// Parses a JSON string into a [`JsonValue`].
    pub fn parse(input: &str) -> Result<Self, String> {
        let mut parser = JsonParser::new(input);
        let val = parser.parse_value(0)?;
        parser.skip_ws();
        if parser.pos < parser.bytes.len() {
            return Err(format!("trailing characters at byte {}", parser.pos));
        }
        Ok(val)
    }

    /// Serializes this [`JsonValue`] into a valid compact JSON string.
    pub fn to_json_string(&self) -> String {
        let mut out = String::new();
        self.write_json(&mut out);
        out
    }

    fn write_json(&self, out: &mut String) {
        match self {
            JsonValue::Null => out.push_str("null"),
            JsonValue::Bool(true) => out.push_str("true"),
            JsonValue::Bool(false) => out.push_str("false"),
            JsonValue::Number(n) => out.push_str(n),
            JsonValue::String(s) => write_escaped_json_string(s, out),
            JsonValue::Array(items) => {
                out.push('[');
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    item.write_json(out);
                }
                out.push(']');
            }
            JsonValue::Object(entries) => {
                out.push('{');
                for (i, (k, v)) in entries.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    write_escaped_json_string(k, out);
                    out.push(':');
                    v.write_json(out);
                }
                out.push('}');
            }
        }
    }
}

impl fmt::Display for JsonValue {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_json_string())
    }
}

fn write_escaped_json_string(s: &str, out: &mut String) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\x08' => out.push_str("\\b"),
            '\x0c' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

const MAX_JSON_DEPTH: usize = 128;

struct JsonParser<'a> {
    src: &'a str,
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn new(src: &'a str) -> Self {
        Self {
            src,
            bytes: src.as_bytes(),
            pos: 0,
        }
    }

    fn skip_ws(&mut self) {
        while self.pos < self.bytes.len()
            && matches!(self.bytes[self.pos], b' ' | b'\t' | b'\r' | b'\n')
        {
            self.pos += 1;
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn parse_value(&mut self, depth: usize) -> Result<JsonValue, String> {
        if depth > MAX_JSON_DEPTH {
            return Err("JSON nesting depth exceeded".to_string());
        }
        self.skip_ws();
        match self.peek() {
            Some(b'n') => self.parse_literal("null", JsonValue::Null),
            Some(b't') => self.parse_literal("true", JsonValue::Bool(true)),
            Some(b'f') => self.parse_literal("false", JsonValue::Bool(false)),
            Some(b'"') => self.parse_string().map(JsonValue::String),
            Some(b'[') => self.parse_array(depth + 1),
            Some(b'{') => self.parse_object(depth + 1),
            Some(b'-' | b'0'..=b'9') => self.parse_number(),
            Some(c) => Err(format!("unexpected byte '{}' at {}", c as char, self.pos)),
            None => Err("unexpected end of JSON input".to_string()),
        }
    }

    fn parse_literal(&mut self, lit: &str, value: JsonValue) -> Result<JsonValue, String> {
        if self.src[self.pos..].starts_with(lit) {
            self.pos += lit.len();
            Ok(value)
        } else {
            Err(format!("expected '{lit}' at byte {}", self.pos))
        }
    }

    fn parse_string(&mut self) -> Result<String, String> {
        if self.peek() != Some(b'"') {
            return Err(format!("expected '\"' at byte {}", self.pos));
        }
        self.pos += 1;
        let mut out = String::new();
        while self.pos < self.bytes.len() {
            let b = self.bytes[self.pos];
            if b == b'"' {
                self.pos += 1;
                return Ok(out);
            }
            if b == b'\\' {
                self.pos += 1;
                let esc = *self
                    .bytes
                    .get(self.pos)
                    .ok_or_else(|| "unterminated escape sequence".to_string())?;
                self.pos += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\x08'),
                    b'f' => out.push('\x0c'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let code = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&code) {
                            if self.src[self.pos..].starts_with("\\u") {
                                self.pos += 2;
                                let low = self.parse_hex4()?;
                                if (0xDC00..=0xDFFF).contains(&low) {
                                    let combined = 0x10000
                                        + (((code as u32 - 0xD800) << 10)
                                            | (low as u32 - 0xDC00));
                                    if let Some(ch) = char::from_u32(combined) {
                                        out.push(ch);
                                    } else {
                                        return Err("invalid surrogate pair".to_string());
                                    }
                                } else {
                                    return Err("invalid low surrogate".to_string());
                                }
                            } else {
                                return Err("unpaired high surrogate".to_string());
                            }
                        } else if let Some(ch) = char::from_u32(code as u32) {
                            out.push(ch);
                        } else {
                            return Err("invalid unicode escape".to_string());
                        }
                    }
                    _ => return Err(format!("invalid escape '\\{}'", esc as char)),
                }
            } else if b < 0x20 {
                return Err(format!("unescaped control char at byte {}", self.pos));
            } else {
                let ch = self.src[self.pos..]
                    .chars()
                    .next()
                    .ok_or_else(|| "invalid UTF-8".to_string())?;
                out.push(ch);
                self.pos += ch.len_utf8();
            }
        }
        Err("unterminated JSON string".to_string())
    }

    fn parse_hex4(&mut self) -> Result<u16, String> {
        if self.pos + 4 > self.bytes.len() {
            return Err("incomplete \\u escape".to_string());
        }
        let slice = &self.src[self.pos..self.pos + 4];
        self.pos += 4;
        u16::from_str_radix(slice, 16).map_err(|_| format!("invalid hex escape '{slice}'"))
    }

    fn parse_number(&mut self) -> Result<JsonValue, String> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(format!("invalid number at byte {start}")),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(format!("invalid decimal at byte {}", self.pos));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(format!("invalid exponent at byte {}", self.pos));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        Ok(JsonValue::Number(self.src[start..self.pos].to_string()))
    }

    fn parse_array(&mut self, depth: usize) -> Result<JsonValue, String> {
        self.pos += 1; // '['
        self.skip_ws();
        let mut items = Vec::new();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(JsonValue::Array(items));
        }
        loop {
            items.push(self.parse_value(depth)?);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(JsonValue::Array(items));
                }
                _ => return Err(format!("expected ',' or ']' at byte {}", self.pos)),
            }
        }
    }

    fn parse_object(&mut self, depth: usize) -> Result<JsonValue, String> {
        self.pos += 1; // '{'
        self.skip_ws();
        let mut entries = Vec::new();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(JsonValue::Object(entries));
        }
        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(format!("expected ':' at byte {}", self.pos));
            }
            self.pos += 1;
            let val = self.parse_value(depth)?;
            entries.push((key, val));
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(JsonValue::Object(entries));
                }
                _ => return Err(format!("expected ',' or '}}' at byte {}", self.pos)),
            }
        }
    }
}

const SENSITIVE_JSON_EXACT: &[&str] = &[
    "password",
    "passwd",
    "pwd",
    "secret",
    "token",
    "apikey",
    "accesskey",
    "secretkey",
    "privatekey",
    "authorization",
    "cookie",
    "setcookie",
    "sessionid",
    "credential",
    "credentials",
    "bearer",
    "refreshtoken",
    "accesstoken",
    "idtoken",
    "clientsecret",
    "connectionstring",
    "databaseurl",
    "xapikey",
    "xauthtoken",
];

const SENSITIVE_JSON_SUFFIXES: &[&str] = &[
    "password",
    "passwd",
    "secret",
    "token",
    "apikey",
    "privatekey",
    "accesskey",
    "secretkey",
    "clientsecret",
];

fn normalize_json_key(key: &str) -> String {
    key.chars()
        .filter(|c| *c != '_' && *c != '-' && !c.is_whitespace())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

fn is_sensitive_json_key(key: &str, extra_keys: &[String]) -> bool {
    let norm = normalize_json_key(key);
    if SENSITIVE_JSON_EXACT.contains(&norm.as_str())
        || SENSITIVE_JSON_SUFFIXES.iter().any(|s| norm.ends_with(s))
    {
        return true;
    }
    extra_keys
        .iter()
        .any(|extra| normalize_json_key(extra) == norm)
}

fn redact_sensitive_branch(value: &JsonValue, options: &RedactOptions) -> (JsonValue, usize) {
    match value {
        JsonValue::Null | JsonValue::Bool(_) => (value.clone(), 0),
        JsonValue::String(s) => {
            if s.is_empty() || s == &options.mask || s == "[REDACTED]" {
                (value.clone(), 0)
            } else {
                (JsonValue::String(options.mask.clone()), 1)
            }
        }
        JsonValue::Number(_) => (JsonValue::String(options.mask.clone()), 1),
        JsonValue::Array(items) => {
            let mut total = 0usize;
            let redacted = items
                .iter()
                .map(|item| {
                    let (v, c) = redact_sensitive_branch(item, options);
                    total += c;
                    v
                })
                .collect();
            (JsonValue::Array(redacted), total)
        }
        JsonValue::Object(entries) => {
            let mut total = 0usize;
            let redacted = entries
                .iter()
                .map(|(k, v)| {
                    let (rv, c) = redact_sensitive_branch(v, options);
                    total += c;
                    (k.clone(), rv)
                })
                .collect();
            (JsonValue::Object(redacted), total)
        }
    }
}

/// Recursively redacts sensitive JSON keys (`password`, `secret`, `token`, `apiKey`,
/// `authorization`, `cookie`, `privateKey`, etc.) and any secret patterns inside string values.
pub fn redact_json_value(value: &JsonValue, options: &RedactOptions) -> (JsonValue, usize) {
    match value {
        JsonValue::Null | JsonValue::Bool(_) | JsonValue::Number(_) => (value.clone(), 0),
        JsonValue::String(s) => {
            let res = redact_sensitive_text(s, options);
            (JsonValue::String(res.redacted), res.redaction_count)
        }
        JsonValue::Array(items) => {
            let mut total = 0usize;
            let redacted = items
                .iter()
                .map(|item| {
                    let (v, c) = redact_json_value(item, options);
                    total += c;
                    v
                })
                .collect();
            (JsonValue::Array(redacted), total)
        }
        JsonValue::Object(entries) => {
            let mut total = 0usize;
            let redacted = entries
                .iter()
                .map(|(k, v)| {
                    if is_sensitive_json_key(k, &options.extra_sensitive_json_keys) {
                        let (rv, c) = redact_sensitive_branch(v, options);
                        total += c;
                        (k.clone(), rv)
                    } else {
                        let (rv, c) = redact_json_value(v, options);
                        total += c;
                        (k.clone(), rv)
                    }
                })
                .collect();
            (JsonValue::Object(redacted), total)
        }
    }
}

/// Parses a JSON string, recursively redacts sensitive keys and secret values, and re-serializes it.
pub fn redact_json_str(input: &str, options: &RedactOptions) -> Result<(String, usize), String> {
    let parsed = JsonValue::parse(input)?;
    let (redacted, count) = redact_json_value(&parsed, options);
    Ok((redacted.to_json_string(), count))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_provider_keys_and_tracks_categories() {
        let input = concat!(
            "aws=AKIAIOSFODNN7EXAMPLE ",
            "gcp=AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe ",
            "gh=ghp_1234567890abcdefghijklmnop ",
            "openai=sk-proj-abcdefghijklmnopqrstuvwxyz123456 ",
            "anth=sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456 ",
            "stripe=sk_live_1234567890abcdef1234"
        );
        let res = redact_sensitive_text(input, &RedactOptions::default());
        assert_eq!(res.redaction_count, 6);
        assert!(!res.redacted.contains("AKIAIOSFODNN7EXAMPLE"));
        assert!(!res.redacted.contains("AIzaSy"));
        assert!(!res.redacted.contains("ghp_"));
        assert!(!res.redacted.contains("sk-proj-"));
        assert!(!res.redacted.contains("sk-ant-"));
        assert!(!res.redacted.contains("sk_live_"));
        assert!(res.categories.contains(&"aws_access_key".to_string()));
        assert!(res.categories.contains(&"gcp_api_key".to_string()));
        assert!(res.categories.contains(&"github_token".to_string()));
        assert!(res.categories.contains(&"openai_key".to_string()));
        assert!(res.categories.contains(&"anthropic_key".to_string()));
        assert!(res.categories.contains(&"stripe_key".to_string()));
    }

    #[test]
    fn redacts_bearer_jwt_and_pem_blocks_preserving_structure() {
        let jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
        let pem = "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtest\n-----END RSA PRIVATE KEY-----";
        let input = format!("Authorization: Bearer mySuperSecretBearerToken12345\njwt={jwt}\n{pem}\nend");
        let res = redact_sensitive_text(&input, &RedactOptions::default());

        assert_eq!(res.redaction_count, 3);
        assert!(res.redacted.contains("Authorization: Bearer [REDACTED]"));
        assert!(res.redacted.contains("jwt=[REDACTED]"));
        assert!(!res.redacted.contains("MIIEowIBAAKCAQEAtest"));
        assert!(res.redacted.ends_with("\nend"));
        assert!(res.categories.contains(&"bearer_token".to_string()));
        assert!(res.categories.contains(&"jwt".to_string()));
        assert!(res.categories.contains(&"pem_private_key".to_string()));
    }

    #[test]
    fn redacts_database_connection_string_passwords_only() {
        let input = "db1=postgres://admin:s3cr3tPass!@db.internal:5432/prod db2=mongodb+srv://app:topSecret99@cluster0.example.net/app";
        let res = redact_sensitive_text(input, &RedactOptions::default());

        assert_eq!(res.redaction_count, 2);
        assert!(res.redacted.contains("postgres://admin:[REDACTED]@db.internal:5432/prod"));
        assert!(res.redacted.contains("mongodb+srv://app:[REDACTED]@cluster0.example.net/app"));
        assert_eq!(res.categories, vec!["db_connection_string"]);
    }

    #[test]
    fn redacts_env_assignments_and_skips_variable_references() {
        let input = "OPENAI_API_KEY=\"my-secret-value\"\nDB_PASSWORD=hunter2\nexport AUTH_TOKEN='tok_12345'\nSAFE_REF_TOKEN=$EXISTING_TOKEN\nPORT=8080\n";
        let res = redact_sensitive_text(input, &RedactOptions::default());

        assert_eq!(res.redaction_count, 3);
        assert!(res.redacted.contains("OPENAI_API_KEY=\"[REDACTED]\""));
        assert!(res.redacted.contains("DB_PASSWORD=[REDACTED]"));
        assert!(res.redacted.contains("export AUTH_TOKEN='[REDACTED]'"));
        assert!(res.redacted.contains("SAFE_REF_TOKEN=$EXISTING_TOKEN"));
        assert!(res.redacted.contains("PORT=8080"));
        assert_eq!(res.categories, vec!["env_secret"]);
    }

    #[test]
    fn redacts_json_sensitive_keys_and_embedded_string_secrets() {
        let raw = r#"{
            "user": "alice",
            "password": "my-password",
            "apiKey": "plain-key-123",
            "headers": {
                "Authorization": "Bearer abcdefghijklmnopqrstuvwxyz",
                "Cookie": "sid=xyz",
                "X-Custom": "safe"
            },
            "nested": {
                "privateKey": "raw-private-key",
                "note": "leaked ghp_1234567890abcdefghijklmnop here",
                "hasPassword": true,
                "maxTokens": 4096
            }
        }"#;

        let (redacted_str, count) = redact_json_str(raw, &RedactOptions::default()).unwrap();
        assert_eq!(count, 6);
        assert!(redacted_str.contains(r#""user":"alice""#));
        assert!(redacted_str.contains(r#""password":"[REDACTED]""#));
        assert!(redacted_str.contains(r#""apiKey":"[REDACTED]""#));
        assert!(redacted_str.contains(r#""Authorization":"[REDACTED]""#));
        assert!(redacted_str.contains(r#""Cookie":"[REDACTED]""#));
        assert!(redacted_str.contains(r#""X-Custom":"safe""#));
        assert!(redacted_str.contains(r#""privateKey":"[REDACTED]""#));
        assert!(redacted_str.contains(r#""note":"leaked [REDACTED] here""#));
        assert!(redacted_str.contains(r#""hasPassword":true"#));
        assert!(redacted_str.contains(r#""maxTokens":4096"#));
    }

    #[test]
    fn respects_custom_options_and_prefix_preservation() {
        let mut opts = RedactOptions::default();
        opts.mask = "***".to_string();
        opts.preserve_prefix_len = 4;
        opts.redact_jwt = false;

        let jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.signature123456";
        let input = format!("tok=ghp_1234567890abcdefghijklmnop jwt={jwt}");
        let res = redact_sensitive_text(&input, &opts);

        assert_eq!(res.redaction_count, 1);
        assert!(res.redacted.contains("tok=ghp_...***"));
        assert!(res.redacted.contains(jwt));
    }
}
