//! MCP resource URI template matcher, MIME/size guardrails, per-client
//! subscription registry, and safe prompt template renderer (`oxed-mcp`).

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

/// Default maximum resource payload size (4 MiB).
pub const DEFAULT_MAX_RESOURCE_BYTES: usize = 4 * 1024 * 1024;

/// Default maximum concurrent resource subscriptions per client.
pub const DEFAULT_MAX_SUBSCRIPTIONS_PER_CLIENT: usize = 128;

/// Errors returned by resource template parsing, guardrail checks,
/// subscription tracking, and prompt rendering.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum ResourceError {
    InvalidTemplate {
        template: String,
        reason: String,
    },
    DuplicateTemplate {
        uri_template: String,
    },
    ResourceNotFound {
        uri: String,
    },
    PayloadTooLarge {
        size: usize,
        max_bytes: usize,
    },
    MimeTypeMissing,
    MimeTypeDenied {
        mime_type: String,
    },
    MimeTypeNotAllowed {
        mime_type: String,
    },
    InvalidSubscription {
        reason: String,
    },
    SubscriptionLimitExceeded {
        client_id: String,
        limit: usize,
    },
    MissingExpansionParam {
        template: String,
        param: String,
    },
    PromptNotFound {
        name: String,
    },
    InvalidPromptTemplate {
        prompt: String,
        reason: String,
    },
    MissingPromptArgument {
        prompt: String,
        argument: String,
    },
    UnknownPromptArgument {
        prompt: String,
        argument: String,
    },
}

impl fmt::Display for ResourceError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidTemplate { template, reason } => {
                write!(f, "invalid URI template '{template}': {reason}")
            }
            Self::DuplicateTemplate { uri_template } => {
                write!(f, "URI template '{uri_template}' is already registered")
            }
            Self::ResourceNotFound { uri } => write!(f, "no resource template matches '{uri}'"),
            Self::PayloadTooLarge { size, max_bytes } => {
                write!(
                    f,
                    "resource payload size {size} bytes exceeds guardrail limit of {max_bytes} bytes"
                )
            }
            Self::MimeTypeMissing => write!(f, "resource MIME type is required by guardrails"),
            Self::MimeTypeDenied { mime_type } => {
                write!(f, "resource MIME type '{mime_type}' is explicitly denied")
            }
            Self::MimeTypeNotAllowed { mime_type } => {
                write!(f, "resource MIME type '{mime_type}' is not in allowlist")
            }
            Self::InvalidSubscription { reason } => write!(f, "invalid subscription: {reason}"),
            Self::SubscriptionLimitExceeded { client_id, limit } => {
                write!(
                    f,
                    "client '{client_id}' exceeded maximum subscription limit ({limit})"
                )
            }
            Self::MissingExpansionParam { template, param } => {
                write!(
                    f,
                    "missing parameter '{param}' while expanding URI template '{template}'"
                )
            }
            Self::PromptNotFound { name } => write!(f, "prompt template '{name}' not found"),
            Self::InvalidPromptTemplate { prompt, reason } => {
                write!(f, "invalid prompt template '{prompt}': {reason}")
            }
            Self::MissingPromptArgument { prompt, argument } => {
                write!(
                    f,
                    "missing required argument '{argument}' for prompt '{prompt}'"
                )
            }
            Self::UnknownPromptArgument { prompt, argument } => {
                write!(f, "unknown argument '{argument}' for prompt '{prompt}'")
            }
        }
    }
}

impl std::error::Error for ResourceError {}

/// Parsed segment of an RFC 6570-style URI template.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
enum TemplateSegment {
    Literal(String),
    /// `{param}` — simple string expansion (single path segment; cannot cross `/`, `?`, `#`).
    SimpleParam(String),
    /// `{+path}` — reserved expansion (may span `/` path separators).
    ReservedParam(String),
}

/// An MCP resource URI template supporting RFC 6570 `{param}` and `{+path}` expressions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResourceTemplate {
    pub uri_template: String,
    pub name: String,
    pub description: String,
    pub mime_type: Option<String>,
    pub max_bytes: Option<usize>,
    #[serde(skip)]
    segments: Vec<TemplateSegment>,
}

impl ResourceTemplate {
    /// Parses and validates an RFC 6570-style URI template (e.g. `oxe://workspace/{id}/file/{+path}`).
    pub fn new(
        uri_template: impl Into<String>,
        name: impl Into<String>,
        description: impl Into<String>,
    ) -> Result<Self, ResourceError> {
        let uri_template = uri_template.into();
        let segments = parse_uri_template(&uri_template)?;
        Ok(Self {
            uri_template,
            name: name.into(),
            description: description.into(),
            mime_type: None,
            max_bytes: None,
            segments,
        })
    }

    /// Attaches an optional expected MIME type to this template.
    pub fn with_mime_type(mut self, mime_type: impl Into<String>) -> Self {
        self.mime_type = Some(mime_type.into());
        self
    }

    /// Attaches an optional per-template payload byte limit.
    pub fn with_max_bytes(mut self, max_bytes: usize) -> Self {
        self.max_bytes = Some(max_bytes);
        self
    }

    /// Returns the ordered list of parameter names declared in this template.
    pub fn param_names(&self) -> Vec<&str> {
        self.segments
            .iter()
            .filter_map(|seg| match seg {
                TemplateSegment::SimpleParam(n) | TemplateSegment::ReservedParam(n) => {
                    Some(n.as_str())
                }
                TemplateSegment::Literal(_) => None,
            })
            .collect()
    }

    /// Attempts to match a concrete URI against this template, extracting decoded parameters.
    pub fn match_uri(&self, uri: &str) -> Option<ResourceMatch> {
        let segments = if self.segments.is_empty() {
            // Handle deserialized templates whose cached segments were skipped.
            parse_uri_template(&self.uri_template).ok()?
        } else {
            self.segments.clone()
        };

        let mut params = BTreeMap::new();
        if match_segments(&segments, uri, &mut params) {
            Some(ResourceMatch {
                uri: uri.to_string(),
                uri_template: self.uri_template.clone(),
                name: self.name.clone(),
                mime_type: self.mime_type.clone(),
                params,
            })
        } else {
            None
        }
    }

    /// Expands this template with the provided parameter map into a concrete URI.
    pub fn expand(&self, params: &BTreeMap<String, String>) -> Result<String, ResourceError> {
        let segments = if self.segments.is_empty() {
            parse_uri_template(&self.uri_template)?
        } else {
            self.segments.clone()
        };

        let mut out = String::with_capacity(self.uri_template.len() + 32);
        for seg in &segments {
            match seg {
                TemplateSegment::Literal(lit) => out.push_str(lit),
                TemplateSegment::SimpleParam(name) => {
                    let val =
                        params
                            .get(name)
                            .ok_or_else(|| ResourceError::MissingExpansionParam {
                                template: self.uri_template.clone(),
                                param: name.clone(),
                            })?;
                    out.push_str(&percent_encode_simple(val));
                }
                TemplateSegment::ReservedParam(name) => {
                    let val =
                        params
                            .get(name)
                            .ok_or_else(|| ResourceError::MissingExpansionParam {
                                template: self.uri_template.clone(),
                                param: name.clone(),
                            })?;
                    out.push_str(&percent_encode_reserved(val));
                }
            }
        }
        Ok(out)
    }

    /// Returns a specificity tuple used to rank multiple matching templates.
    /// Higher values indicate more specific matches.
    fn specificity(&self) -> (usize, usize, usize) {
        let mut literal_bytes = 0usize;
        let mut simple_params = 0usize;
        let mut reserved_params = 0usize;
        for seg in &self.segments {
            match seg {
                TemplateSegment::Literal(s) => literal_bytes += s.len(),
                TemplateSegment::SimpleParam(_) => simple_params += 1,
                TemplateSegment::ReservedParam(_) => reserved_params += 1,
            }
        }
        // Prefer: no reserved params (invert), more literal bytes, fewer simple params (invert).
        (
            usize::MAX - reserved_params,
            literal_bytes,
            usize::MAX - simple_params,
        )
    }
}

/// Successful match of a concrete URI against a registered `ResourceTemplate`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResourceMatch {
    pub uri: String,
    pub uri_template: String,
    pub name: String,
    pub mime_type: Option<String>,
    pub params: BTreeMap<String, String>,
}

/// Guardrails enforcing MIME allow/deny rules, payload byte limits, and
/// subscription quotas across MCP resources.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ResourceGuardrails {
    pub max_bytes: usize,
    /// Allowed MIME patterns (e.g. `text/*`, `application/json`). Empty means allow all unless denied.
    pub allowed_mime_patterns: Vec<String>,
    /// Denied MIME patterns (evaluated before allowlist; deny always wins).
    pub denied_mime_patterns: Vec<String>,
    /// Whether payloads without a declared MIME type are permitted.
    pub allow_missing_mime: bool,
    /// Maximum number of active resource subscriptions per client.
    pub max_subscriptions_per_client: usize,
}

impl Default for ResourceGuardrails {
    fn default() -> Self {
        Self {
            max_bytes: DEFAULT_MAX_RESOURCE_BYTES,
            allowed_mime_patterns: Vec::new(),
            denied_mime_patterns: vec![
                "application/x-executable".to_string(),
                "application/x-msdownload".to_string(),
            ],
            allow_missing_mime: true,
            max_subscriptions_per_client: DEFAULT_MAX_SUBSCRIPTIONS_PER_CLIENT,
        }
    }
}

impl ResourceGuardrails {
    /// Validates a resource payload's MIME type and byte length against configured guardrails.
    pub fn validate_payload(
        &self,
        mime_type: Option<&str>,
        byte_len: usize,
    ) -> Result<(), ResourceError> {
        if byte_len > self.max_bytes {
            return Err(ResourceError::PayloadTooLarge {
                size: byte_len,
                max_bytes: self.max_bytes,
            });
        }

        match mime_type.map(normalize_mime).filter(|m| !m.is_empty()) {
            None => {
                if !self.allow_missing_mime {
                    return Err(ResourceError::MimeTypeMissing);
                }
            }
            Some(mime) => {
                if self
                    .denied_mime_patterns
                    .iter()
                    .any(|pat| mime_matches_pattern(&mime, pat))
                {
                    return Err(ResourceError::MimeTypeDenied { mime_type: mime });
                }
                if !self.allowed_mime_patterns.is_empty()
                    && !self
                        .allowed_mime_patterns
                        .iter()
                        .any(|pat| mime_matches_pattern(&mime, pat))
                {
                    return Err(ResourceError::MimeTypeNotAllowed { mime_type: mime });
                }
            }
        }

        Ok(())
    }
}

/// Escaping mode applied to interpolated argument values when rendering a prompt template.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum PromptEscapeMode {
    #[default]
    Plain,
    Markdown,
    JsonString,
    Xml,
}

/// Declaration of a single prompt argument.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptArgument {
    pub name: String,
    pub description: String,
    pub required: bool,
    pub default_value: Option<String>,
}

impl PromptArgument {
    pub fn required(name: impl Into<String>, description: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            description: description.into(),
            required: true,
            default_value: None,
        }
    }

    pub fn optional(
        name: impl Into<String>,
        description: impl Into<String>,
        default_value: Option<String>,
    ) -> Self {
        Self {
            name: name.into(),
            description: description.into(),
            required: false,
            default_value,
        }
    }
}

/// An MCP prompt template using `{{arg}}` placeholders with typed required/optional
/// parameter declarations and configurable output escaping.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PromptTemplate {
    pub name: String,
    pub description: String,
    pub template: String,
    pub arguments: Vec<PromptArgument>,
    pub escape_mode: PromptEscapeMode,
    /// When `true`, passing an argument not listed in `arguments` returns an error.
    pub strict_unknown_args: bool,
}

impl PromptTemplate {
    pub fn new(
        name: impl Into<String>,
        description: impl Into<String>,
        template: impl Into<String>,
    ) -> Self {
        Self {
            name: name.into(),
            description: description.into(),
            template: template.into(),
            arguments: Vec::new(),
            escape_mode: PromptEscapeMode::Plain,
            strict_unknown_args: false,
        }
    }

    pub fn with_argument(mut self, arg: PromptArgument) -> Self {
        self.arguments.push(arg);
        self
    }

    pub fn with_escape_mode(mut self, mode: PromptEscapeMode) -> Self {
        self.escape_mode = mode;
        self
    }

    pub fn with_strict_unknown_args(mut self, strict: bool) -> Self {
        self.strict_unknown_args = strict;
        self
    }
}

/// Result of rendering a `PromptTemplate` with bound arguments.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RenderedPrompt {
    pub name: String,
    pub text: String,
    /// Effective raw argument values bound during rendering (including defaults).
    pub bound_arguments: BTreeMap<String, String>,
    /// Optional arguments omitted without a default value (substituted with empty string).
    pub missing_optional_arguments: Vec<String>,
}

/// Renders a `PromptTemplate` with single-pass placeholder substitution and escaping.
///
/// Single-pass substitution guarantees that argument values containing `{{other}}`
/// are never re-interpolated. Literal braces can be escaped in the template via `\{{`.
pub fn render_prompt_template(
    template: &PromptTemplate,
    args: &BTreeMap<String, String>,
) -> Result<RenderedPrompt, ResourceError> {
    if template.name.trim().is_empty() {
        return Err(ResourceError::InvalidPromptTemplate {
            prompt: template.name.clone(),
            reason: "prompt name must not be empty".to_string(),
        });
    }

    let declared: BTreeMap<&str, &PromptArgument> = template
        .arguments
        .iter()
        .map(|a| (a.name.as_str(), a))
        .collect();

    if template.strict_unknown_args {
        for key in args.keys() {
            if !declared.contains_key(key.as_str()) {
                return Err(ResourceError::UnknownPromptArgument {
                    prompt: template.name.clone(),
                    argument: key.clone(),
                });
            }
        }
    }

    let mut bound_arguments = BTreeMap::new();
    let mut missing_optional_arguments = Vec::new();

    for arg_spec in &template.arguments {
        if let Some(val) = args.get(&arg_spec.name) {
            bound_arguments.insert(arg_spec.name.clone(), val.clone());
        } else if let Some(default_val) = &arg_spec.default_value {
            bound_arguments.insert(arg_spec.name.clone(), default_val.clone());
        } else if arg_spec.required {
            return Err(ResourceError::MissingPromptArgument {
                prompt: template.name.clone(),
                argument: arg_spec.name.clone(),
            });
        } else {
            missing_optional_arguments.push(arg_spec.name.clone());
            bound_arguments.insert(arg_spec.name.clone(), String::new());
        }
    }

    // In non-strict mode, also allow extra arguments referenced directly in the template.
    for (k, v) in args {
        bound_arguments
            .entry(k.clone())
            .or_insert_with(|| v.clone());
    }

    let mut out = String::with_capacity(template.template.len());
    let bytes = template.template.as_bytes();
    let mut i = 0usize;

    while i < bytes.len() {
        // Support escaped literal `\{{`
        if bytes[i] == b'\\' && i + 2 < bytes.len() && bytes[i + 1] == b'{' && bytes[i + 2] == b'{'
        {
            out.push_str("{{");
            i += 3;
            continue;
        }

        if bytes[i] == b'{' && i + 1 < bytes.len() && bytes[i + 1] == b'{' {
            let start = i + 2;
            let Some(rel_end) = template.template[start..].find("}}") else {
                return Err(ResourceError::InvalidPromptTemplate {
                    prompt: template.name.clone(),
                    reason: "unclosed '{{' placeholder".to_string(),
                });
            };
            let raw_key = template.template[start..start + rel_end].trim();
            if raw_key.is_empty() || !is_valid_ident(raw_key) {
                return Err(ResourceError::InvalidPromptTemplate {
                    prompt: template.name.clone(),
                    reason: format!("invalid placeholder name '{raw_key}'"),
                });
            }

            let val =
                bound_arguments
                    .get(raw_key)
                    .ok_or_else(|| ResourceError::MissingPromptArgument {
                        prompt: template.name.clone(),
                        argument: raw_key.to_string(),
                    })?;

            out.push_str(&escape_prompt_value(val, template.escape_mode));
            i = start + rel_end + 2;
        } else {
            let ch = template.template[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
    }

    Ok(RenderedPrompt {
        name: template.name.clone(),
        text: out,
        bound_arguments,
        missing_optional_arguments,
    })
}

/// Central registry for MCP resource templates, MIME/byte guardrails,
/// per-client URI subscriptions, and prompt templates.
#[derive(Debug, Default, Clone)]
pub struct ResourceRegistry {
    templates: BTreeMap<String, ResourceTemplate>,
    prompts: BTreeMap<String, PromptTemplate>,
    uri_subscribers: BTreeMap<String, BTreeSet<String>>,
    client_subscriptions: BTreeMap<String, BTreeSet<String>>,
    guardrails: ResourceGuardrails,
}

impl ResourceRegistry {
    /// Creates a new registry with the specified guardrails.
    pub fn new(guardrails: ResourceGuardrails) -> Self {
        Self {
            templates: BTreeMap::new(),
            prompts: BTreeMap::new(),
            uri_subscribers: BTreeMap::new(),
            client_subscriptions: BTreeMap::new(),
            guardrails,
        }
    }

    /// Returns the active resource guardrails.
    pub fn guardrails(&self) -> &ResourceGuardrails {
        &self.guardrails
    }

    /// Replaces the active resource guardrails.
    pub fn set_guardrails(&mut self, guardrails: ResourceGuardrails) {
        self.guardrails = guardrails;
    }

    /// Registers a validated resource URI template.
    pub fn register_template(&mut self, template: ResourceTemplate) -> Result<(), ResourceError> {
        if self.templates.contains_key(&template.uri_template) {
            return Err(ResourceError::DuplicateTemplate {
                uri_template: template.uri_template,
            });
        }
        self.templates
            .insert(template.uri_template.clone(), template);
        Ok(())
    }

    /// Removes a registered resource template by its URI template string.
    pub fn unregister_template(&mut self, uri_template: &str) -> Option<ResourceTemplate> {
        self.templates.remove(uri_template)
    }

    /// Lists all registered resource templates in deterministic order.
    pub fn list_templates(&self) -> Vec<&ResourceTemplate> {
        self.templates.values().collect()
    }

    /// Finds the highest-specificity template matching `uri`.
    pub fn match_uri(&self, uri: &str) -> Option<ResourceMatch> {
        let mut best: Option<((usize, usize, usize), ResourceMatch)> = None;
        for tpl in self.templates.values() {
            if let Some(m) = tpl.match_uri(uri) {
                let score = tpl.specificity();
                let replace = match &best {
                    None => true,
                    Some((best_score, best_match)) => {
                        score > *best_score
                            || (score == *best_score && m.uri_template < best_match.uri_template)
                    }
                };
                if replace {
                    best = Some((score, m));
                }
            }
        }
        best.map(|(_, m)| m)
    }

    /// Matches `uri` against registered templates and enforces both global
    /// and per-template MIME/byte guardrails.
    pub fn validate_resource_payload(
        &self,
        uri: &str,
        mime_type: Option<&str>,
        byte_len: usize,
    ) -> Result<ResourceMatch, ResourceError> {
        let matched = self
            .match_uri(uri)
            .ok_or_else(|| ResourceError::ResourceNotFound {
                uri: uri.to_string(),
            })?;

        let template = &self.templates[&matched.uri_template];
        let effective_mime = mime_type.or(template.mime_type.as_deref());

        if let Some(tpl_max) = template.max_bytes {
            if byte_len > tpl_max {
                return Err(ResourceError::PayloadTooLarge {
                    size: byte_len,
                    max_bytes: tpl_max,
                });
            }
        }

        self.guardrails.validate_payload(effective_mime, byte_len)?;
        Ok(matched)
    }

    /// Subscribes `client_id` to updates for `uri`.
    /// Returns `Ok(true)` if newly subscribed, or `Ok(false)` if already subscribed.
    pub fn subscribe(&mut self, client_id: &str, uri: &str) -> Result<bool, ResourceError> {
        if client_id.trim().is_empty() {
            return Err(ResourceError::InvalidSubscription {
                reason: "client_id must not be empty".to_string(),
            });
        }
        if uri.trim().is_empty() {
            return Err(ResourceError::InvalidSubscription {
                reason: "resource uri must not be empty".to_string(),
            });
        }

        let client_set = self
            .client_subscriptions
            .entry(client_id.to_string())
            .or_default();

        if client_set.contains(uri) {
            return Ok(false);
        }

        if client_set.len() >= self.guardrails.max_subscriptions_per_client {
            return Err(ResourceError::SubscriptionLimitExceeded {
                client_id: client_id.to_string(),
                limit: self.guardrails.max_subscriptions_per_client,
            });
        }

        client_set.insert(uri.to_string());
        self.uri_subscribers
            .entry(uri.to_string())
            .or_default()
            .insert(client_id.to_string());
        Ok(true)
    }

    /// Unsubscribes `client_id` from `uri`. Returns `true` if the subscription existed.
    pub fn unsubscribe(&mut self, client_id: &str, uri: &str) -> bool {
        let removed = self
            .client_subscriptions
            .get_mut(client_id)
            .map(|set| set.remove(uri))
            .unwrap_or(false);

        if removed {
            if let Some(set) = self.client_subscriptions.get(client_id) {
                if set.is_empty() {
                    self.client_subscriptions.remove(client_id);
                }
            }
            if let Some(subs) = self.uri_subscribers.get_mut(uri) {
                subs.remove(client_id);
                if subs.is_empty() {
                    self.uri_subscribers.remove(uri);
                }
            }
        }
        removed
    }

    /// Removes all subscriptions held by `client_id` (e.g. on client disconnect).
    /// Returns the number of subscriptions removed.
    pub fn unsubscribe_client(&mut self, client_id: &str) -> usize {
        let Some(uris) = self.client_subscriptions.remove(client_id) else {
            return 0;
        };
        let count = uris.len();
        for uri in uris {
            if let Some(subs) = self.uri_subscribers.get_mut(&uri) {
                subs.remove(client_id);
                if subs.is_empty() {
                    self.uri_subscribers.remove(&uri);
                }
            }
        }
        count
    }

    /// Returns all client IDs subscribed to `uri` (either directly or via a
    /// registered template URI that matches `uri`).
    pub fn subscribers_for_uri(&self, uri: &str) -> Vec<String> {
        let mut clients = BTreeSet::new();
        if let Some(direct) = self.uri_subscribers.get(uri) {
            clients.extend(direct.iter().cloned());
        }
        for (tpl_uri, tpl) in &self.templates {
            if let Some(tpl_subs) = self.uri_subscribers.get(tpl_uri) {
                if tpl.match_uri(uri).is_some() {
                    clients.extend(tpl_subs.iter().cloned());
                }
            }
        }
        clients.into_iter().collect()
    }

    /// Lists all URIs currently subscribed by `client_id`.
    pub fn subscriptions_for_client(&self, client_id: &str) -> Vec<String> {
        self.client_subscriptions
            .get(client_id)
            .map(|s| s.iter().cloned().collect())
            .unwrap_or_default()
    }

    /// Registers or replaces a prompt template.
    pub fn register_prompt(&mut self, prompt: PromptTemplate) -> Result<(), ResourceError> {
        if prompt.name.trim().is_empty() {
            return Err(ResourceError::InvalidPromptTemplate {
                prompt: prompt.name,
                reason: "prompt name must not be empty".to_string(),
            });
        }
        self.prompts.insert(prompt.name.clone(), prompt);
        Ok(())
    }

    /// Retrieves a registered prompt template by name.
    pub fn get_prompt(&self, name: &str) -> Option<&PromptTemplate> {
        self.prompts.get(name)
    }

    /// Lists all registered prompt templates in deterministic order.
    pub fn list_prompts(&self) -> Vec<&PromptTemplate> {
        self.prompts.values().collect()
    }

    /// Renders a registered prompt template by name.
    pub fn render_prompt(
        &self,
        name: &str,
        args: &BTreeMap<String, String>,
    ) -> Result<RenderedPrompt, ResourceError> {
        let prompt = self
            .prompts
            .get(name)
            .ok_or_else(|| ResourceError::PromptNotFound {
                name: name.to_string(),
            })?;
        render_prompt_template(prompt, args)
    }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

fn parse_uri_template(template: &str) -> Result<Vec<TemplateSegment>, ResourceError> {
    if template.trim().is_empty() {
        return Err(ResourceError::InvalidTemplate {
            template: template.to_string(),
            reason: "template must not be empty".to_string(),
        });
    }

    let mut segments = Vec::new();
    let mut seen_params = BTreeSet::new();
    let mut literal_buf = String::new();
    let mut chars = template.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch == '}' {
            return Err(ResourceError::InvalidTemplate {
                template: template.to_string(),
                reason: "unmatched '}'".to_string(),
            });
        }
        if ch == '{' {
            if !literal_buf.is_empty() {
                segments.push(TemplateSegment::Literal(std::mem::take(&mut literal_buf)));
            }
            let mut expr = String::new();
            let mut closed = false;
            for inner in chars.by_ref() {
                if inner == '{' {
                    return Err(ResourceError::InvalidTemplate {
                        template: template.to_string(),
                        reason: "nested '{' inside template expression".to_string(),
                    });
                }
                if inner == '}' {
                    closed = true;
                    break;
                }
                expr.push(inner);
            }
            if !closed {
                return Err(ResourceError::InvalidTemplate {
                    template: template.to_string(),
                    reason: "unclosed '{' expression".to_string(),
                });
            }

            let (reserved, name) = if let Some(stripped) = expr.strip_prefix('+') {
                (true, stripped)
            } else {
                (false, expr.as_str())
            };

            if name.is_empty() || !is_valid_ident(name) {
                return Err(ResourceError::InvalidTemplate {
                    template: template.to_string(),
                    reason: format!("invalid parameter expression '{{{expr}}}'"),
                });
            }

            if !seen_params.insert(name.to_string()) {
                return Err(ResourceError::InvalidTemplate {
                    template: template.to_string(),
                    reason: format!("duplicate parameter '{name}'"),
                });
            }

            if matches!(
                segments.last(),
                Some(TemplateSegment::SimpleParam(_) | TemplateSegment::ReservedParam(_))
            ) {
                return Err(ResourceError::InvalidTemplate {
                    template: template.to_string(),
                    reason: "adjacent parameters must be separated by a literal".to_string(),
                });
            }

            if reserved {
                segments.push(TemplateSegment::ReservedParam(name.to_string()));
            } else {
                segments.push(TemplateSegment::SimpleParam(name.to_string()));
            }
        } else {
            literal_buf.push(ch);
        }
    }

    if !literal_buf.is_empty() {
        segments.push(TemplateSegment::Literal(literal_buf));
    }

    Ok(segments)
}

fn match_segments(
    segments: &[TemplateSegment],
    input: &str,
    params: &mut BTreeMap<String, String>,
) -> bool {
    let Some((first, rest_segments)) = segments.split_first() else {
        return input.is_empty();
    };

    match first {
        TemplateSegment::Literal(lit) => {
            let Some(remaining) = input.strip_prefix(lit.as_str()) else {
                return false;
            };
            match_segments(rest_segments, remaining, params)
        }
        TemplateSegment::SimpleParam(name) => {
            // Simple `{param}` stops before '/', '?', '#'
            let boundary = input
                .find(|c| matches!(c, '/' | '?' | '#'))
                .unwrap_or(input.len());

            if rest_segments.is_empty() {
                if input.is_empty() || boundary != input.len() {
                    return false;
                }
                params.insert(name.clone(), percent_decode(input));
                return true;
            }

            // Next segment is guaranteed to be a Literal by parser invariants.
            let TemplateSegment::Literal(next_lit) = &rest_segments[0] else {
                return false;
            };

            let mut pos = match input.chars().next() {
                Some(ch) => ch.len_utf8(),
                None => return false,
            };
            while pos <= boundary {
                if input[pos..].starts_with(next_lit.as_str()) {
                    let captured = &input[..pos];
                    let prev = params.insert(name.clone(), percent_decode(captured));
                    if match_segments(rest_segments, &input[pos..], params) {
                        return true;
                    }
                    if let Some(old) = prev {
                        params.insert(name.clone(), old);
                    } else {
                        params.remove(name);
                    }
                }
                // Advance to next UTF-8 char boundary.
                let Some(ch) = input[pos..].chars().next() else {
                    break;
                };
                pos += ch.len_utf8();
            }
            false
        }
        TemplateSegment::ReservedParam(name) => {
            if rest_segments.is_empty() {
                if input.is_empty() {
                    return false;
                }
                params.insert(name.clone(), percent_decode(input));
                return true;
            }

            let TemplateSegment::Literal(next_lit) = &rest_segments[0] else {
                return false;
            };

            // Try matching `next_lit` at every char boundary >= 1st char (greedy rightmost first so
            // nested paths like `a/b/meta` match `{+path}/meta` cleanly).
            let mut candidate_positions = Vec::new();
            let mut idx = match input.chars().next() {
                Some(ch) => ch.len_utf8(),
                None => return false,
            };
            while idx < input.len() {
                if input[idx..].starts_with(next_lit.as_str()) {
                    candidate_positions.push(idx);
                }
                let Some(ch) = input[idx..].chars().next() else {
                    break;
                };
                idx += ch.len_utf8();
            }

            for pos in candidate_positions.into_iter().rev() {
                let captured = &input[..pos];
                let prev = params.insert(name.clone(), percent_decode(captured));
                if match_segments(rest_segments, &input[pos..], params) {
                    return true;
                }
                if let Some(old) = prev {
                    params.insert(name.clone(), old);
                } else {
                    params.remove(name);
                }
            }
            false
        }
    }
}

fn is_valid_ident(s: &str) -> bool {
    !s.is_empty()
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn normalize_mime(raw: &str) -> String {
    raw.split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

fn mime_matches_pattern(mime: &str, pattern: &str) -> bool {
    let pat = normalize_mime(pattern);
    if pat == "*/*" || pat == "*" {
        return true;
    }
    if let Some(prefix) = pat.strip_suffix("/*") {
        if let Some((mime_type, _)) = mime.split_once('/') {
            return mime_type == prefix;
        }
        return false;
    }
    mime == pat
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_encode_simple(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn percent_encode_reserved(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric()
            || matches!(
                b,
                b'-' | b'.' | b'_' | b'~' | b'/' | b':' | b'@' | b'!' | b'$' | b'&' | b'+' | b','
            )
        {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn escape_prompt_value(val: &str, mode: PromptEscapeMode) -> String {
    match mode {
        PromptEscapeMode::Plain => val.to_string(),
        PromptEscapeMode::Markdown => {
            let mut out = String::with_capacity(val.len());
            for ch in val.chars() {
                if matches!(
                    ch,
                    '\\' | '`' | '*' | '_' | '[' | ']' | '<' | '>' | '#' | '|'
                ) {
                    out.push('\\');
                }
                out.push(ch);
            }
            out
        }
        PromptEscapeMode::JsonString => {
            let mut out = String::with_capacity(val.len());
            for ch in val.chars() {
                match ch {
                    '\\' => out.push_str("\\\\"),
                    '"' => out.push_str("\\\""),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
                    c => out.push(c),
                }
            }
            out
        }
        PromptEscapeMode::Xml => {
            let mut out = String::with_capacity(val.len());
            for ch in val.chars() {
                match ch {
                    '&' => out.push_str("&amp;"),
                    '<' => out.push_str("&lt;"),
                    '>' => out.push_str("&gt;"),
                    '"' => out.push_str("&quot;"),
                    '\'' => out.push_str("&apos;"),
                    c => out.push(c),
                }
            }
            out
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_simple_and_reserved_uri_template_params() {
        let tpl = ResourceTemplate::new(
            "oxe://workspace/{id}/file/{+path}",
            "workspace-file",
            "Read a file inside a workspace",
        )
        .expect("valid template");

        let matched = tpl
            .match_uri("oxe://workspace/ws-42/file/src/crates/oxed-mcp/lib.rs")
            .expect("should match");
        assert_eq!(matched.params.get("id").map(String::as_str), Some("ws-42"));
        assert_eq!(
            matched.params.get("path").map(String::as_str),
            Some("src/crates/oxed-mcp/lib.rs")
        );

        // Simple param `{id}` must not cross `/`
        assert!(tpl
            .match_uri("oxe://workspace/a/b/file/readme.md")
            .is_none());
        // Empty `{+path}` must not match
        assert!(tpl.match_uri("oxe://workspace/ws-42/file/").is_none());
    }

    #[test]
    fn matches_reserved_param_with_trailing_literal_and_percent_decoding() {
        let tpl = ResourceTemplate::new(
            "oxe://repo/{org}/blob/{+path}/meta",
            "blob-meta",
            "Blob metadata",
        )
        .unwrap();

        let matched = tpl
            .match_uri("oxe://repo/acme%20corp/blob/docs/my%20file.md/meta")
            .expect("should match");
        assert_eq!(
            matched.params.get("org").map(String::as_str),
            Some("acme corp")
        );
        assert_eq!(
            matched.params.get("path").map(String::as_str),
            Some("docs/my file.md")
        );

        // Round-trip expansion
        let expanded = tpl.expand(&matched.params).expect("expand ok");
        assert_eq!(
            expanded,
            "oxe://repo/acme%20corp/blob/docs/my%20file.md/meta"
        );
    }

    #[test]
    fn rejects_invalid_uri_templates() {
        assert!(ResourceTemplate::new("", "empty", "").is_err());
        assert!(ResourceTemplate::new("oxe://{unclosed", "bad", "").is_err());
        assert!(ResourceTemplate::new("oxe://{a}{b}", "adjacent", "").is_err());
        assert!(ResourceTemplate::new("oxe://{id}/x/{id}", "dup", "").is_err());
        assert!(ResourceTemplate::new("oxe://{}", "empty-param", "").is_err());
    }

    #[test]
    fn registry_prefers_higher_specificity_template() {
        let mut reg = ResourceRegistry::default();
        reg.register_template(
            ResourceTemplate::new("oxe://workspace/{id}/{+path}", "generic", "generic").unwrap(),
        )
        .unwrap();
        reg.register_template(
            ResourceTemplate::new("oxe://workspace/{id}/file/{+path}", "file", "file").unwrap(),
        )
        .unwrap();

        let m = reg
            .match_uri("oxe://workspace/main/file/a/b.rs")
            .expect("matched");
        assert_eq!(m.name, "file");
        assert_eq!(m.params.get("path").map(String::as_str), Some("a/b.rs"));
    }

    #[test]
    fn enforces_mime_and_max_byte_guardrails() {
        let guardrails = ResourceGuardrails {
            max_bytes: 1024,
            allowed_mime_patterns: vec!["text/*".to_string(), "application/json".to_string()],
            denied_mime_patterns: vec!["text/html".to_string()],
            allow_missing_mime: false,
            max_subscriptions_per_client: 4,
        };

        // Allowed MIME + valid size (including charset parameter)
        assert!(guardrails
            .validate_payload(Some("text/plain; charset=utf-8"), 512)
            .is_ok());
        assert!(guardrails
            .validate_payload(Some("application/json"), 1024)
            .is_ok());

        // Deny overrides allowlist (`text/html` denied despite `text/*` allow)
        assert_eq!(
            guardrails.validate_payload(Some("text/html"), 100),
            Err(ResourceError::MimeTypeDenied {
                mime_type: "text/html".to_string()
            })
        );

        // Not in allowlist
        assert_eq!(
            guardrails.validate_payload(Some("image/png"), 100),
            Err(ResourceError::MimeTypeNotAllowed {
                mime_type: "image/png".to_string()
            })
        );

        // Missing MIME rejected when `allow_missing_mime == false`
        assert_eq!(
            guardrails.validate_payload(None, 100),
            Err(ResourceError::MimeTypeMissing)
        );

        // Oversized payload rejected
        assert_eq!(
            guardrails.validate_payload(Some("text/plain"), 2048),
            Err(ResourceError::PayloadTooLarge {
                size: 2048,
                max_bytes: 1024
            })
        );
    }

    #[test]
    fn registry_tracks_subscriptions_and_enforces_quota() {
        let guardrails = ResourceGuardrails {
            max_subscriptions_per_client: 2,
            ..Default::default()
        };
        let mut reg = ResourceRegistry::new(guardrails);
        reg.register_template(
            ResourceTemplate::new("oxe://workspace/{id}/file/{+path}", "ws-file", "").unwrap(),
        )
        .unwrap();

        let uri1 = "oxe://workspace/w1/file/src/main.rs";
        let uri2 = "oxe://workspace/w1/file/Cargo.toml";
        let uri3 = "oxe://workspace/w1/file/README.md";

        assert_eq!(reg.subscribe("client-a", uri1), Ok(true));
        // Duplicate subscribe is idempotent
        assert_eq!(reg.subscribe("client-a", uri1), Ok(false));
        assert_eq!(reg.subscribe("client-a", uri2), Ok(true));
        // Quota exceeded
        assert_eq!(
            reg.subscribe("client-a", uri3),
            Err(ResourceError::SubscriptionLimitExceeded {
                client_id: "client-a".to_string(),
                limit: 2
            })
        );

        // Template-level subscriber receives notifications for matching concrete URIs
        assert_eq!(
            reg.subscribe("client-b", "oxe://workspace/{id}/file/{+path}"),
            Ok(true)
        );
        assert_eq!(
            reg.subscribers_for_uri(uri1),
            vec!["client-a".to_string(), "client-b".to_string()]
        );

        // Unsubscribe single and bulk client disconnect
        assert!(reg.unsubscribe("client-a", uri1));
        assert_eq!(reg.subscribers_for_uri(uri1), vec!["client-b".to_string()]);
        assert_eq!(reg.unsubscribe_client("client-a"), 1);
        assert!(reg.subscriptions_for_client("client-a").is_empty());
    }

    #[test]
    fn renders_prompt_template_with_required_optional_defaults_and_escaping() {
        let prompt = PromptTemplate::new(
            "code_review",
            "Review a diff snippet",
            "Review {{file}} ({{lang}}): {{snippet}} \\{{literal}} {{notes}}",
        )
        .with_argument(PromptArgument::required("file", "Target file path"))
        .with_argument(PromptArgument::optional(
            "lang",
            "Language",
            Some("rust".to_string()),
        ))
        .with_argument(PromptArgument::required("snippet", "Code snippet"))
        .with_argument(PromptArgument::optional("notes", "Extra notes", None))
        .with_escape_mode(PromptEscapeMode::Markdown)
        .with_strict_unknown_args(true);

        // Missing required argument fails
        let mut incomplete = BTreeMap::new();
        incomplete.insert("file".to_string(), "lib.rs".to_string());
        assert_eq!(
            render_prompt_template(&prompt, &incomplete),
            Err(ResourceError::MissingPromptArgument {
                prompt: "code_review".to_string(),
                argument: "snippet".to_string()
            })
        );

        // Unknown argument fails in strict mode
        let mut with_unknown = BTreeMap::new();
        with_unknown.insert("file".to_string(), "lib.rs".to_string());
        with_unknown.insert("snippet".to_string(), "fn main() {}".to_string());
        with_unknown.insert("evil".to_string(), "x".to_string());
        assert_eq!(
            render_prompt_template(&prompt, &with_unknown),
            Err(ResourceError::UnknownPromptArgument {
                prompt: "code_review".to_string(),
                argument: "evil".to_string()
            })
        );

        // Valid render: escapes markdown, preserves literal `{{literal}}`, does NOT double-interpolate `{{file}}`
        let mut args = BTreeMap::new();
        args.insert("file".to_string(), "src/a_b.rs".to_string());
        args.insert("snippet".to_string(), "*bold* `{{file}}`".to_string());

        let rendered = render_prompt_template(&prompt, &args).expect("render ok");
        assert_eq!(
            rendered.text,
            "Review src/a\\_b.rs (rust): \\*bold\\* \\`{{file}}\\` {{literal}} "
        );
        assert_eq!(rendered.missing_optional_arguments, vec!["notes"]);
        assert_eq!(
            rendered.bound_arguments.get("lang").map(String::as_str),
            Some("rust")
        );
    }

    #[test]
    fn renders_prompt_with_json_and_xml_escaping() {
        let json_prompt = PromptTemplate::new("json_msg", "", r#"{"msg":"{{body}}"}"#)
            .with_argument(PromptArgument::required("body", "Body"))
            .with_escape_mode(PromptEscapeMode::JsonString);

        let mut args = BTreeMap::new();
        args.insert("body".to_string(), "hello \"world\"\nline2".to_string());
        let rendered = render_prompt_template(&json_prompt, &args).unwrap();
        assert_eq!(rendered.text, r#"{"msg":"hello \"world\"\nline2"}"#);

        let xml_prompt = PromptTemplate::new("xml_msg", "", "<note>{{body}}</note>")
            .with_argument(PromptArgument::required("body", "Body"))
            .with_escape_mode(PromptEscapeMode::Xml);
        let mut xml_args = BTreeMap::new();
        xml_args.insert("body".to_string(), "1 < 2 & 'ok'".to_string());
        let xml_rendered = render_prompt_template(&xml_prompt, &xml_args).unwrap();
        assert_eq!(
            xml_rendered.text,
            "<note>1 &lt; 2 &amp; &apos;ok&apos;</note>"
        );
    }
}
