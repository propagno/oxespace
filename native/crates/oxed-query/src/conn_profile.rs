//! Pure-Rust database connection URL parser, normalizer, validator, and
//! credential scrubber (`oxed-query`).
//!
//! Supports `postgres://`, `postgresql://`, `mongodb://`, `mongodb+srv://`,
//! `mysql://`, `mariadb://`, `redis://`, `rediss://`, and `sqlite://` with
//! IPv6 literals, replica-set host lists, dialect default ports, TLS/timeout
//! normalization, and safe credential redaction.

use serde_json::{json, Value};
use std::collections::HashSet;
use std::fmt;

/// Supported database connection dialects.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConnectionDialect {
    Postgres,
    MongoDb,
    MongoDbSrv,
    MySql,
    MariaDb,
    Redis,
    RedisTls,
    Sqlite,
}

impl ConnectionDialect {
    /// Returns the camelCase wire identifier for this dialect.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Postgres => "postgres",
            Self::MongoDb => "mongodb",
            Self::MongoDbSrv => "mongodbSrv",
            Self::MySql => "mysql",
            Self::MariaDb => "mariadb",
            Self::Redis => "redis",
            Self::RedisTls => "redisTls",
            Self::Sqlite => "sqlite",
        }
    }

    /// Canonical normalized URL scheme for this dialect.
    pub fn canonical_scheme(&self) -> &'static str {
        match self {
            Self::Postgres => "postgresql",
            Self::MongoDb => "mongodb",
            Self::MongoDbSrv => "mongodb+srv",
            Self::MySql => "mysql",
            Self::MariaDb => "mariadb",
            Self::Redis => "redis",
            Self::RedisTls => "rediss",
            Self::Sqlite => "sqlite",
        }
    }

    /// Default TCP port for this dialect, or `None` for SRV / file-based dialects.
    pub fn default_port(&self) -> Option<u16> {
        match self {
            Self::Postgres => Some(5432),
            Self::MongoDb => Some(27017),
            Self::MongoDbSrv => None,
            Self::MySql | Self::MariaDb => Some(3306),
            Self::Redis | Self::RedisTls => Some(6379),
            Self::Sqlite => None,
        }
    }

    /// Returns `true` if the URL scheme itself implies TLS transport.
    pub fn implies_tls(&self) -> bool {
        matches!(self, Self::MongoDbSrv | Self::RedisTls)
    }

    fn from_scheme(scheme: &str) -> Option<Self> {
        match scheme {
            "postgres" | "postgresql" => Some(Self::Postgres),
            "mongodb" => Some(Self::MongoDb),
            "mongodb+srv" => Some(Self::MongoDbSrv),
            "mysql" => Some(Self::MySql),
            "mariadb" => Some(Self::MariaDb),
            "redis" => Some(Self::Redis),
            "rediss" => Some(Self::RedisTls),
            "sqlite" => Some(Self::Sqlite),
            _ => None,
        }
    }
}

/// Normalized TLS / SSL transport requirement.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TlsMode {
    Disabled,
    Allow,
    Prefer,
    Require,
    VerifyCa,
    VerifyFull,
    Unspecified,
}

impl TlsMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Disabled => "disabled",
            Self::Allow => "allow",
            Self::Prefer => "prefer",
            Self::Require => "require",
            Self::VerifyCa => "verifyCa",
            Self::VerifyFull => "verifyFull",
            Self::Unspecified => "unspecified",
        }
    }

    pub fn is_enforced(&self) -> bool {
        matches!(self, Self::Require | Self::VerifyCa | Self::VerifyFull)
    }
}

/// Parsed TLS configuration derived from scheme and query parameters.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TlsConfig {
    pub mode: TlsMode,
    pub explicit: bool,
    pub implied_by_scheme: bool,
}

impl TlsConfig {
    pub fn to_json(&self) -> Value {
        json!({
            "mode": self.mode.as_str(),
            "explicit": self.explicit,
            "impliedByScheme": self.implied_by_scheme,
        })
    }
}

/// A single host/port target in a connection profile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectionHost {
    pub host: String,
    pub port: Option<u16>,
    pub is_ipv6: bool,
}

impl ConnectionHost {
    pub fn to_json(&self) -> Value {
        json!({
            "host": self.host,
            "port": self.port,
            "isIpv6": self.is_ipv6,
        })
    }

    fn format_authority(&self) -> String {
        let host_part = if self.is_ipv6 {
            format!("[{}]", self.host)
        } else {
            self.host.clone()
        };
        match self.port {
            Some(p) => format!("{host_part}:{p}"),
            None => host_part,
        }
    }

    fn is_loopback(&self) -> bool {
        let lower = self.host.to_ascii_lowercase();
        lower == "localhost"
            || lower == "::1"
            || lower == "0:0:0:0:0:0:0:1"
            || lower.starts_with("127.")
    }
}

/// Parsed, normalized, and scrubbed database connection profile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectionProfile {
    pub scheme: String,
    pub dialect: ConnectionDialect,
    pub username: Option<String>,
    pub has_password: bool,
    pub password: Option<String>,
    pub hosts: Vec<ConnectionHost>,
    pub database: Option<String>,
    pub query_params: Vec<(String, String)>,
    pub tls: TlsConfig,
    pub auth_source: Option<String>,
    pub connect_timeout_ms: Option<u64>,
    pub socket_timeout_ms: Option<u64>,
    pub replica_set: Option<String>,
    pub normalized_url: String,
    pub scrubbed_url: String,
}

impl ConnectionProfile {
    /// Serializes this profile to camelCase JSON while strictly omitting the raw password.
    pub fn to_json(&self) -> Value {
        let safe_params: Vec<Value> = self
            .query_params
            .iter()
            .map(|(k, v)| {
                let display_val = if is_sensitive_param_key(k) {
                    "***"
                } else {
                    v.as_str()
                };
                json!({ "key": k, "value": display_val })
            })
            .collect();

        json!({
            "scheme": self.scheme,
            "dialect": self.dialect.as_str(),
            "username": self.username,
            "hasPassword": self.has_password,
            "hosts": self.hosts.iter().map(ConnectionHost::to_json).collect::<Vec<_>>(),
            "database": self.database,
            "queryParams": safe_params,
            "tls": self.tls.to_json(),
            "authSource": self.auth_source,
            "connectTimeoutMs": self.connect_timeout_ms,
            "socketTimeoutMs": self.socket_timeout_ms,
            "replicaSet": self.replica_set,
            "normalizedUrl": self.normalized_url,
            "scrubbedUrl": self.scrubbed_url,
        })
    }
}

/// Errors returned when parsing a malformed or dangerous connection URL.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConnectionUrlError {
    EmptyUrl,
    ControlCharacters,
    MissingScheme,
    UnsupportedScheme(String),
    EmptyHost,
    InvalidIpv6Literal(String),
    InvalidPort(String),
    InvalidPercentEncoding,
}

impl ConnectionUrlError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::EmptyUrl => "EMPTY_URL",
            Self::ControlCharacters => "CONTROL_CHARACTERS",
            Self::MissingScheme => "MISSING_SCHEME",
            Self::UnsupportedScheme(_) => "UNSUPPORTED_SCHEME",
            Self::EmptyHost => "EMPTY_HOST",
            Self::InvalidIpv6Literal(_) => "INVALID_IPV6_LITERAL",
            Self::InvalidPort(_) => "INVALID_PORT",
            Self::InvalidPercentEncoding => "INVALID_PERCENT_ENCODING",
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "code": self.code(),
            "message": self.to_string(),
        })
    }
}

impl fmt::Display for ConnectionUrlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyUrl => write!(f, "connection URL is empty"),
            Self::ControlCharacters => {
                write!(f, "connection URL contains forbidden ASCII control characters")
            }
            Self::MissingScheme => write!(f, "connection URL is missing a '://' scheme separator"),
            Self::UnsupportedScheme(s) => write!(f, "unsupported connection URL scheme '{s}'"),
            Self::EmptyHost => write!(f, "connection URL contains an empty hostname"),
            Self::InvalidIpv6Literal(s) => write!(f, "invalid IPv6 host literal '{s}'"),
            Self::InvalidPort(s) => write!(f, "invalid TCP port '{s}'"),
            Self::InvalidPercentEncoding => {
                write!(f, "invalid percent-encoding sequence in connection URL")
            }
        }
    }
}

impl std::error::Error for ConnectionUrlError {}

/// Severity of a connection profile validation issue.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ValidationSeverity {
    Error,
    Warning,
}

impl ValidationSeverity {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Error => "error",
            Self::Warning => "warning",
        }
    }
}

/// Structured error or warning from `validate_connection_profile`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidationIssue {
    pub code: String,
    pub severity: ValidationSeverity,
    pub message: String,
}

impl ValidationIssue {
    pub fn to_json(&self) -> Value {
        json!({
            "code": self.code,
            "severity": self.severity.as_str(),
            "message": self.message,
        })
    }
}

/// Result of validating a parsed `ConnectionProfile`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectionValidationReport {
    pub valid: bool,
    pub errors: Vec<ValidationIssue>,
    pub warnings: Vec<ValidationIssue>,
}

impl ConnectionValidationReport {
    pub fn to_json(&self) -> Value {
        json!({
            "valid": self.valid,
            "errors": self.errors.iter().map(ValidationIssue::to_json).collect::<Vec<_>>(),
            "warnings": self.warnings.iter().map(ValidationIssue::to_json).collect::<Vec<_>>(),
        })
    }
}

/// Parses, normalizes, and scrubs a database connection URL.
pub fn parse_connection_url(raw_url: &str) -> Result<ConnectionProfile, ConnectionUrlError> {
    if contains_control_chars(raw_url) {
        return Err(ConnectionUrlError::ControlCharacters);
    }

    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err(ConnectionUrlError::EmptyUrl);
    }

    let Some(scheme_pos) = trimmed.find("://") else {
        return Err(ConnectionUrlError::MissingScheme);
    };

    let scheme = trimmed[..scheme_pos].to_ascii_lowercase();
    let Some(dialect) = ConnectionDialect::from_scheme(&scheme) else {
        return Err(ConnectionUrlError::UnsupportedScheme(scheme));
    };

    let after_scheme = &trimmed[scheme_pos + 3..];
    // Strip optional URL fragment (`#...`).
    let without_fragment = after_scheme
        .split_once('#')
        .map(|(head, _)| head)
        .unwrap_or(after_scheme);

    if dialect == ConnectionDialect::Sqlite {
        return parse_sqlite_profile(scheme, without_fragment);
    }

    // Separate query string from authority + path.
    let (auth_and_path, raw_query) = match without_fragment.split_once('?') {
        Some((head, q)) => (head, Some(q)),
        None => (without_fragment, None),
    };

    // Separate authority from `/database` path.
    let (authority, raw_path) = match auth_and_path.split_once('/') {
        Some((auth, path)) => (auth, Some(path)),
        None => (auth_and_path, None),
    };

    // Split userinfo from host list using the LAST `@` so unencoded `@` inside
    // passwords does not truncate the host list.
    let (username, password, host_list_str) = match authority.rfind('@') {
        Some(at_idx) => {
            let userinfo = &authority[..at_idx];
            let hosts_str = &authority[at_idx + 1..];
            let (u, p) = match userinfo.split_once(':') {
                Some((u_raw, p_raw)) => (
                    if u_raw.is_empty() {
                        None
                    } else {
                        Some(percent_decode(u_raw)?)
                    },
                    Some(percent_decode(p_raw)?),
                ),
                None => (
                    if userinfo.is_empty() {
                        None
                    } else {
                        Some(percent_decode(userinfo)?)
                    },
                    None,
                ),
            };
            (u, p, hosts_str)
        }
        None => (None, None, authority),
    };

    let hosts = parse_host_list(host_list_str, dialect)?;
    let database = match raw_path {
        Some(p) if !p.is_empty() => Some(percent_decode(p)?),
        _ => None,
    };
    let query_params = match raw_query {
        Some(q) => parse_query_params(q)?,
        None => Vec::new(),
    };

    let tls = extract_tls_config(dialect, &query_params);
    let auth_source = find_param_ci(&query_params, &["authsource"]);
    let replica_set = find_param_ci(&query_params, &["replicaset"]);
    let connect_timeout_ms = extract_connect_timeout_ms(dialect, &query_params);
    let socket_timeout_ms = extract_socket_timeout_ms(&query_params);

    let has_password = password.is_some();
    let scrubbed_url = build_url(
        &scheme,
        username.as_deref(),
        has_password,
        &hosts,
        database.as_deref(),
        &query_params,
    );
    let normalized_url = build_url(
        dialect.canonical_scheme(),
        username.as_deref(),
        has_password,
        &hosts,
        database.as_deref(),
        &query_params,
    );

    Ok(ConnectionProfile {
        scheme,
        dialect,
        username,
        has_password,
        password,
        hosts,
        database,
        query_params,
        tls,
        auth_source,
        connect_timeout_ms,
        socket_timeout_ms,
        replica_set,
        normalized_url,
        scrubbed_url,
    })
}

/// Masks passwords and sensitive query parameters in a connection URL.
///
/// Falls back to a safe best-effort redactor even when the URL is malformed or
/// uses an unsupported scheme so credentials never leak into logs.
pub fn scrub_connection_url(raw_url: &str) -> String {
    if let Ok(profile) = parse_connection_url(raw_url) {
        return profile.scrubbed_url;
    }

    // Best-effort fallback for malformed or unknown-scheme URLs.
    let trimmed = raw_url.trim();
    let Some(scheme_pos) = trimmed.find("://") else {
        return trimmed.to_string();
    };

    let scheme_prefix = &trimmed[..scheme_pos + 3];
    let rest = &trimmed[scheme_pos + 3..];
    let (auth_and_path, raw_query) = match rest.split_once('?') {
        Some((head, q)) => (head, Some(q)),
        None => (rest, None),
    };

    let (authority, path_suffix) = match auth_and_path.find('/') {
        Some(idx) => (&auth_and_path[..idx], &auth_and_path[idx..]),
        None => (auth_and_path, ""),
    };

    let scrubbed_authority = match authority.rfind('@') {
        Some(at_idx) => {
            let userinfo = &authority[..at_idx];
            let host_part = &authority[at_idx + 1..];
            let masked_userinfo = match userinfo.split_once(':') {
                Some((user, _)) => format!("{user}:***"),
                None => userinfo.to_string(),
            };
            format!("{masked_userinfo}@{host_part}")
        }
        None => authority.to_string(),
    };

    let mut out = format!("{scheme_prefix}{scrubbed_authority}{path_suffix}");
    if let Some(q) = raw_query {
        let scrubbed_q = q
            .split('&')
            .filter(|seg| !seg.is_empty())
            .map(|seg| match seg.split_once('=') {
                Some((k, v)) => {
                    if is_sensitive_param_key(k) {
                        format!("{k}=***")
                    } else {
                        format!("{k}={v}")
                    }
                }
                None => seg.to_string(),
            })
            .collect::<Vec<_>>()
            .join("&");
        if !scrubbed_q.is_empty() {
            out.push('?');
            out.push_str(&scrubbed_q);
        }
    }
    out
}

/// Validates a parsed `ConnectionProfile` for structural errors and security warnings.
pub fn validate_connection_profile(profile: &ConnectionProfile) -> ConnectionValidationReport {
    let mut errors: Vec<ValidationIssue> = Vec::new();
    let mut warnings: Vec<ValidationIssue> = Vec::new();

    if contains_control_chars(&profile.scheme)
        || profile
            .username
            .as_deref()
            .map(contains_control_chars)
            .unwrap_or(false)
        || profile
            .database
            .as_deref()
            .map(contains_control_chars)
            .unwrap_or(false)
        || profile
            .hosts
            .iter()
            .any(|h| contains_control_chars(&h.host))
    {
        errors.push(ValidationIssue {
            code: "CONTROL_CHARACTERS".to_string(),
            severity: ValidationSeverity::Error,
            message: "Profile contains forbidden ASCII control characters.".to_string(),
        });
    }

    if profile.dialect == ConnectionDialect::Sqlite {
        if profile
            .database
            .as_deref()
            .map(|d| d.trim().is_empty())
            .unwrap_or(true)
        {
            errors.push(ValidationIssue {
                code: "EMPTY_SQLITE_PATH".to_string(),
                severity: ValidationSeverity::Error,
                message: "SQLite connection URL must specify a database file path or ':memory:'."
                    .to_string(),
            });
        }
    } else {
        if profile.hosts.is_empty() {
            errors.push(ValidationIssue {
                code: "EMPTY_HOSTS".to_string(),
                severity: ValidationSeverity::Error,
                message: "Connection profile must contain at least one host.".to_string(),
            });
        }

        let mut seen_hosts = HashSet::new();
        for host in &profile.hosts {
            if host.host.trim().is_empty() {
                errors.push(ValidationIssue {
                    code: "EMPTY_HOST".to_string(),
                    severity: ValidationSeverity::Error,
                    message: "Host entry cannot be empty.".to_string(),
                });
            }
            if host.port == Some(0) {
                errors.push(ValidationIssue {
                    code: "INVALID_PORT".to_string(),
                    severity: ValidationSeverity::Error,
                    message: format!("Host '{}' specifies invalid port 0.", host.host),
                });
            }
            let dedup_key = format!("{}:{:?}", host.host.to_ascii_lowercase(), host.port);
            if !seen_hosts.insert(dedup_key) {
                warnings.push(ValidationIssue {
                    code: "DUPLICATE_HOST".to_string(),
                    severity: ValidationSeverity::Warning,
                    message: format!("Duplicate host entry '{}' in host list.", host.host),
                });
            }
        }

        if profile.dialect == ConnectionDialect::MongoDbSrv {
            if profile.hosts.len() > 1 {
                errors.push(ValidationIssue {
                    code: "SRV_MULTIPLE_HOSTS".to_string(),
                    severity: ValidationSeverity::Error,
                    message: "mongodb+srv:// URLs must specify a single DNS seedlist host."
                        .to_string(),
                });
            }
            if profile.hosts.iter().any(|h| h.port.is_some()) {
                errors.push(ValidationIssue {
                    code: "SRV_EXPLICIT_PORT".to_string(),
                    severity: ValidationSeverity::Error,
                    message: "mongodb+srv:// URLs must not specify an explicit port.".to_string(),
                });
            }
        }

        // TLS mismatch and plaintext remote checks.
        if profile.tls.implied_by_scheme && profile.tls.mode == TlsMode::Disabled {
            warnings.push(ValidationIssue {
                code: "INSECURE_TLS_MISMATCH".to_string(),
                severity: ValidationSeverity::Warning,
                message: format!(
                    "Scheme '{}' implies TLS, but query parameters explicitly disable TLS.",
                    profile.scheme
                ),
            });
        }

        let any_remote = profile.hosts.iter().any(|h| !h.is_loopback());
        if any_remote && profile.tls.mode == TlsMode::Disabled {
            warnings.push(ValidationIssue {
                code: "PLAINTEXT_REMOTE_CONNECTION".to_string(),
                severity: ValidationSeverity::Warning,
                message: "TLS is explicitly disabled for a non-loopback database host.".to_string(),
            });
        }

        if any_remote && profile.has_password && !profile.tls.mode.is_enforced() {
            warnings.push(ValidationIssue {
                code: "UNENCRYPTED_CREDENTIALS".to_string(),
                severity: ValidationSeverity::Warning,
                message: "Credentials are configured for a remote host without enforced TLS."
                    .to_string(),
            });
        }
    }

    if let Some(pass) = &profile.password {
        if pass.is_empty() && profile.username.is_some() {
            warnings.push(ValidationIssue {
                code: "EMPTY_PASSWORD".to_string(),
                severity: ValidationSeverity::Warning,
                message: "Username is specified with an empty password.".to_string(),
            });
        }
    }

    if profile.connect_timeout_ms == Some(0) {
        warnings.push(ValidationIssue {
            code: "ZERO_TIMEOUT".to_string(),
            severity: ValidationSeverity::Warning,
            message: "connectTimeoutMs is set to 0ms, which may disable connection timeouts."
                .to_string(),
        });
    }

    ConnectionValidationReport {
        valid: errors.is_empty(),
        errors,
        warnings,
    }
}

fn parse_sqlite_profile(
    scheme: String,
    without_fragment: &str,
) -> Result<ConnectionProfile, ConnectionUrlError> {
    let (path_raw, raw_query) = match without_fragment.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (without_fragment, None),
    };

    let database = if path_raw.is_empty() {
        None
    } else {
        Some(percent_decode(path_raw)?)
    };
    let query_params = match raw_query {
        Some(q) => parse_query_params(q)?,
        None => Vec::new(),
    };

    let mut scrubbed_url = format!("{scheme}://");
    if let Some(db) = &database {
        scrubbed_url.push_str(db);
    }
    append_scrubbed_query(&mut scrubbed_url, &query_params);

    Ok(ConnectionProfile {
        scheme,
        dialect: ConnectionDialect::Sqlite,
        username: None,
        has_password: false,
        password: None,
        hosts: Vec::new(),
        database,
        query_params,
        tls: TlsConfig {
            mode: TlsMode::Unspecified,
            explicit: false,
            implied_by_scheme: false,
        },
        auth_source: None,
        connect_timeout_ms: None,
        socket_timeout_ms: None,
        replica_set: None,
        normalized_url: scrubbed_url.clone(),
        scrubbed_url,
    })
}

fn parse_host_list(
    host_list_str: &str,
    dialect: ConnectionDialect,
) -> Result<Vec<ConnectionHost>, ConnectionUrlError> {
    if host_list_str.is_empty() {
        return Err(ConnectionUrlError::EmptyHost);
    }

    let mut hosts = Vec::new();
    for entry in host_list_str.split(',') {
        let entry = entry.trim();
        if entry.is_empty() {
            return Err(ConnectionUrlError::EmptyHost);
        }

        if entry.starts_with('[') {
            let Some(close_idx) = entry.find(']') else {
                return Err(ConnectionUrlError::InvalidIpv6Literal(entry.to_string()));
            };
            let ipv6_host = &entry[1..close_idx];
            if ipv6_host.is_empty() || !is_valid_ipv6_chars(ipv6_host) {
                return Err(ConnectionUrlError::InvalidIpv6Literal(entry.to_string()));
            }
            let rest = &entry[close_idx + 1..];
            let port = if rest.is_empty() {
                dialect.default_port()
            } else if let Some(port_str) = rest.strip_prefix(':') {
                Some(parse_port(port_str)?)
            } else {
                return Err(ConnectionUrlError::InvalidIpv6Literal(entry.to_string()));
            };

            hosts.push(ConnectionHost {
                host: ipv6_host.to_string(),
                port,
                is_ipv6: true,
            });
        } else {
            let colon_count = entry.bytes().filter(|&b| b == b':').count();
            if colon_count > 1 {
                return Err(ConnectionUrlError::InvalidIpv6Literal(entry.to_string()));
            }
            let (host_raw, port) = if let Some((h, port_str)) = entry.split_once(':') {
                (h, Some(parse_port(port_str)?))
            } else {
                (entry, dialect.default_port())
            };

            let host = percent_decode(host_raw)?;
            if host.is_empty() {
                return Err(ConnectionUrlError::EmptyHost);
            }
            hosts.push(ConnectionHost {
                host,
                port,
                is_ipv6: false,
            });
        }
    }

    Ok(hosts)
}

fn parse_port(port_str: &str) -> Result<u16, ConnectionUrlError> {
    if port_str.is_empty() {
        return Err(ConnectionUrlError::InvalidPort(port_str.to_string()));
    }
    let port = port_str
        .parse::<u16>()
        .map_err(|_| ConnectionUrlError::InvalidPort(port_str.to_string()))?;
    if port == 0 {
        return Err(ConnectionUrlError::InvalidPort(port_str.to_string()));
    }
    Ok(port)
}

fn is_valid_ipv6_chars(s: &str) -> bool {
    s.contains(':')
        && s.bytes()
            .all(|b| b.is_ascii_hexdigit() || b == b':' || b == b'.' || b == b'%')
}

fn parse_query_params(raw_query: &str) -> Result<Vec<(String, String)>, ConnectionUrlError> {
    let mut params = Vec::new();
    for pair in raw_query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k_raw, v_raw) = match pair.split_once('=') {
            Some((k, v)) => (k, v),
            None => (pair, ""),
        };
        params.push((percent_decode(k_raw)?, percent_decode(v_raw)?));
    }
    Ok(params)
}

fn extract_tls_config(dialect: ConnectionDialect, params: &[(String, String)]) -> TlsConfig {
    let implied_by_scheme = dialect.implies_tls();

    if let Some(sslmode) = find_param_ci(params, &["sslmode", "ssl-mode"]) {
        let mode = match sslmode.to_ascii_lowercase().as_str() {
            "disable" | "disabled" | "false" | "0" => TlsMode::Disabled,
            "allow" => TlsMode::Allow,
            "prefer" | "preferred" => TlsMode::Prefer,
            "require" | "required" | "true" | "1" => TlsMode::Require,
            "verify-ca" | "verify_ca" => TlsMode::VerifyCa,
            "verify-full" | "verify_full" | "verify_identity" => TlsMode::VerifyFull,
            _ => TlsMode::Unspecified,
        };
        return TlsConfig {
            mode,
            explicit: true,
            implied_by_scheme,
        };
    }

    if let Some(flag) = find_param_ci(params, &["tls", "ssl"]) {
        let mode = match flag.to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" | "require" => TlsMode::Require,
            "false" | "0" | "no" | "disable" => TlsMode::Disabled,
            _ => TlsMode::Unspecified,
        };
        return TlsConfig {
            mode,
            explicit: true,
            implied_by_scheme,
        };
    }

    TlsConfig {
        mode: if implied_by_scheme {
            TlsMode::Require
        } else {
            TlsMode::Unspecified
        },
        explicit: false,
        implied_by_scheme,
    }
}

fn extract_connect_timeout_ms(
    dialect: ConnectionDialect,
    params: &[(String, String)],
) -> Option<u64> {
    if let Some(ms) = find_param_ci(params, &["connecttimeoutms", "connect_timeout_ms"]) {
        return ms.parse::<u64>().ok();
    }
    if let Some(raw) = find_param_ci(params, &["connect_timeout", "connecttimeout"]) {
        let val = raw.parse::<u64>().ok()?;
        // PostgreSQL `connect_timeout` is expressed in seconds.
        if dialect == ConnectionDialect::Postgres {
            return val.checked_mul(1000);
        }
        return Some(val);
    }
    None
}

fn extract_socket_timeout_ms(params: &[(String, String)]) -> Option<u64> {
    find_param_ci(
        params,
        &[
            "sockettimeoutms",
            "socket_timeout_ms",
            "statement_timeout",
            "readtimeout",
        ],
    )
    .and_then(|v| v.parse::<u64>().ok())
}

fn find_param_ci(params: &[(String, String)], keys_lower: &[&str]) -> Option<String> {
    for (k, v) in params {
        let k_lower = k.to_ascii_lowercase();
        if keys_lower.iter().any(|&target| target == k_lower) {
            return Some(v.clone());
        }
    }
    None
}

fn build_url(
    scheme: &str,
    username: Option<&str>,
    has_password: bool,
    hosts: &[ConnectionHost],
    database: Option<&str>,
    query_params: &[(String, String)],
) -> String {
    let mut out = format!("{scheme}://");
    if username.is_some() || has_password {
        if let Some(u) = username {
            out.push_str(u);
        }
        if has_password {
            out.push_str(":***");
        }
        out.push('@');
    }

    let hosts_joined = hosts
        .iter()
        .map(ConnectionHost::format_authority)
        .collect::<Vec<_>>()
        .join(",");
    out.push_str(&hosts_joined);

    if let Some(db) = database {
        out.push('/');
        out.push_str(db);
    }

    append_scrubbed_query(&mut out, query_params);
    out
}

fn append_scrubbed_query(out: &mut String, query_params: &[(String, String)]) {
    if query_params.is_empty() {
        return;
    }
    out.push('?');
    for (idx, (k, v)) in query_params.iter().enumerate() {
        if idx > 0 {
            out.push('&');
        }
        out.push_str(k);
        out.push('=');
        if is_sensitive_param_key(k) {
            out.push_str("***");
        } else {
            out.push_str(v);
        }
    }
}

fn is_sensitive_param_key(key: &str) -> bool {
    matches!(
        key.to_ascii_lowercase().as_str(),
        "password"
            | "passwd"
            | "pwd"
            | "pass"
            | "token"
            | "authtoken"
            | "auth_token"
            | "access_token"
            | "secret"
            | "apikey"
            | "api_key"
            | "sslpassword"
            | "tlscertificatekeyfilepassword"
    )
}

fn contains_control_chars(s: &str) -> bool {
    s.bytes().any(|b| b < 0x20 || b == 0x7F)
}

fn percent_decode(input: &str) -> Result<String, ConnectionUrlError> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;

    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(ConnectionUrlError::InvalidPercentEncoding);
            }
            let hi = hex_val(bytes[i + 1]).ok_or(ConnectionUrlError::InvalidPercentEncoding)?;
            let lo = hex_val(bytes[i + 2]).ok_or(ConnectionUrlError::InvalidPercentEncoding)?;
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }

    String::from_utf8(out).map_err(|_| ConnectionUrlError::InvalidPercentEncoding)
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_postgres_ipv6_url_and_scrubs_credentials() {
        let raw = "postgres://admin:s3cr%40t@[::1]:5433/app_db?sslmode=verify-full&connect_timeout=5&token=topsecret";
        let profile = parse_connection_url(raw).expect("valid postgres ipv6 url");

        assert_eq!(profile.dialect, ConnectionDialect::Postgres);
        assert_eq!(profile.username.as_deref(), Some("admin"));
        assert!(profile.has_password);
        assert_eq!(profile.password.as_deref(), Some("s3cr@t"));
        assert_eq!(profile.hosts.len(), 1);
        assert_eq!(profile.hosts[0].host, "::1");
        assert_eq!(profile.hosts[0].port, Some(5433));
        assert!(profile.hosts[0].is_ipv6);
        assert_eq!(profile.database.as_deref(), Some("app_db"));
        assert_eq!(profile.tls.mode, TlsMode::VerifyFull);
        assert_eq!(profile.connect_timeout_ms, Some(5000));

        assert!(!profile.scrubbed_url.contains("s3cr@t"));
        assert!(!profile.scrubbed_url.contains("topsecret"));
        assert!(profile.scrubbed_url.contains("admin:***@[::1]:5433/app_db"));
        assert!(profile.scrubbed_url.contains("token=***"));
        assert!(profile.normalized_url.starts_with("postgresql://"));

        // JSON serialization must never leak raw password.
        let json = profile.to_json();
        assert_eq!(json["hasPassword"], true);
        assert!(json.get("password").is_none());
    }

    #[test]
    fn parses_mongodb_replica_set_and_srv_urls() {
        let rs_url = "mongodb://svc:pw@rs1.db.local:27017,rs2.db.local,[::1]:27018/analytics?replicaSet=rs0&authSource=admin&tls=true&connectTimeoutMS=3000&socketTimeoutMS=15000";
        let rs = parse_connection_url(rs_url).expect("valid replica set url");
        assert_eq!(rs.dialect, ConnectionDialect::MongoDb);
        assert_eq!(rs.hosts.len(), 3);
        assert_eq!(rs.hosts[1].port, Some(27017));
        assert!(rs.hosts[2].is_ipv6);
        assert_eq!(rs.hosts[2].port, Some(27018));
        assert_eq!(rs.replica_set.as_deref(), Some("rs0"));
        assert_eq!(rs.auth_source.as_deref(), Some("admin"));
        assert_eq!(rs.connect_timeout_ms, Some(3000));
        assert_eq!(rs.socket_timeout_ms, Some(15000));
        assert_eq!(rs.tls.mode, TlsMode::Require);

        let srv_url = "mongodb+srv://app:pw@cluster0.example.net/prod?authSource=admin";
        let srv = parse_connection_url(srv_url).expect("valid srv url");
        assert_eq!(srv.dialect, ConnectionDialect::MongoDbSrv);
        assert_eq!(srv.hosts.len(), 1);
        assert_eq!(srv.hosts[0].port, None);
        assert!(srv.tls.implied_by_scheme);
        assert_eq!(srv.tls.mode, TlsMode::Require);
        let report = validate_connection_profile(&srv);
        assert!(report.valid);
        assert!(report.warnings.is_empty());
    }

    #[test]
    fn parses_mysql_mariadb_redis_and_sqlite_defaults() {
        let mysql = parse_connection_url("mysql://root@db.local/shop").unwrap();
        assert_eq!(mysql.dialect, ConnectionDialect::MySql);
        assert_eq!(mysql.hosts[0].port, Some(3306));

        let mariadb = parse_connection_url("mariadb://root@db.local/shop").unwrap();
        assert_eq!(mariadb.dialect, ConnectionDialect::MariaDb);
        assert_eq!(mariadb.hosts[0].port, Some(3306));

        let rediss = parse_connection_url("rediss://:mysecret@cache.example.com/0").unwrap();
        assert_eq!(rediss.dialect, ConnectionDialect::RedisTls);
        assert_eq!(rediss.hosts[0].port, Some(6379));
        assert_eq!(rediss.username, None);
        assert!(rediss.has_password);
        assert_eq!(rediss.tls.mode, TlsMode::Require);

        let sqlite = parse_connection_url("sqlite://:memory:").unwrap();
        assert_eq!(sqlite.dialect, ConnectionDialect::Sqlite);
        assert_eq!(sqlite.database.as_deref(), Some(":memory:"));
        assert!(sqlite.hosts.is_empty());
        assert!(validate_connection_profile(&sqlite).valid);
    }

    #[test]
    fn rejects_malformed_and_dangerous_inputs() {
        assert_eq!(
            parse_connection_url("postgres://user:pass@localhost/db\r\n"),
            Err(ConnectionUrlError::ControlCharacters)
        );
        assert_eq!(
            parse_connection_url("postgres://user:pass@/db"),
            Err(ConnectionUrlError::EmptyHost)
        );
        assert_eq!(
            parse_connection_url("postgres://user:pass@localhost:99999/db"),
            Err(ConnectionUrlError::InvalidPort("99999".to_string()))
        );
        assert_eq!(
            parse_connection_url("postgres://user:pass@localhost:0/db"),
            Err(ConnectionUrlError::InvalidPort("0".to_string()))
        );
        assert!(matches!(
            parse_connection_url("postgres://user:pass@[::1/db"),
            Err(ConnectionUrlError::InvalidIpv6Literal(_))
        ));
    }

    #[test]
    fn validates_insecure_tls_mismatch_and_srv_port_errors() {
        let mismatch = parse_connection_url("rediss://user:pw@cache.example.com?tls=false").unwrap();
        let report = validate_connection_profile(&mismatch);
        assert!(report.valid);
        assert!(report
            .warnings
            .iter()
            .any(|w| w.code == "INSECURE_TLS_MISMATCH"));
        assert!(report
            .warnings
            .iter()
            .any(|w| w.code == "PLAINTEXT_REMOTE_CONNECTION"));
        assert!(report
            .warnings
            .iter()
            .any(|w| w.code == "UNENCRYPTED_CREDENTIALS"));

        let bad_srv = parse_connection_url("mongodb+srv://cluster.example.net:27017/app").unwrap();
        let srv_report = validate_connection_profile(&bad_srv);
        assert!(!srv_report.valid);
        assert!(srv_report
            .errors
            .iter()
            .any(|e| e.code == "SRV_EXPLICIT_PORT"));
    }

    #[test]
    fn scrubs_malformed_and_unknown_scheme_urls_safely() {
        let scrubbed = scrub_connection_url(
            "customdb://alice:supersecret@db.internal:99999/main?apiKey=xyz123&mode=ro",
        );
        assert!(!scrubbed.contains("supersecret"));
        assert!(!scrubbed.contains("xyz123"));
        assert_eq!(
            scrubbed,
            "customdb://alice:***@db.internal:99999/main?apiKey=***&mode=ro"
        );
    }
}
