//! Distributed retry-budget and error-classification scheduler (`RetryBudget`).
//!
//! Classifies provider and transport errors (`TransientRateLimit`, `NetworkTimeout`,
//! `ServerError`, `ContextOverflow`, `AuthExpired`, `Fatal`), honors server-supplied
//! `retry_after_ms` hints over local exponential backoff, enforces a global sliding-window
//! retry token bucket to prevent retry storms, and recommends targeted recovery actions
//! (`CompactContext` on `ContextOverflow`, `Reauthenticate` on `AuthExpired`).

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, VecDeque};

/// Canonical error classification driving retry and recovery decisions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RetryErrorClass {
    TransientRateLimit,
    NetworkTimeout,
    ServerError,
    ContextOverflow,
    AuthExpired,
    Fatal,
}

impl RetryErrorClass {
    /// Returns `true` if this error class is eligible for an automatic retry attempt.
    pub const fn is_retryable(self) -> bool {
        matches!(
            self,
            RetryErrorClass::TransientRateLimit
                | RetryErrorClass::NetworkTimeout
                | RetryErrorClass::ServerError
        )
    }

    /// Returns a stable camelCase key for stats aggregation.
    pub const fn as_key(self) -> &'static str {
        match self {
            RetryErrorClass::TransientRateLimit => "transientRateLimit",
            RetryErrorClass::NetworkTimeout => "networkTimeout",
            RetryErrorClass::ServerError => "serverError",
            RetryErrorClass::ContextOverflow => "contextOverflow",
            RetryErrorClass::AuthExpired => "authExpired",
            RetryErrorClass::Fatal => "fatal",
        }
    }
}

/// Raw error metadata supplied to `RetryBudget` for classification and scheduling.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorSignal {
    pub status_code: Option<u16>,
    pub error_code: Option<String>,
    pub message: String,
    /// Server-provided retry delay hint (e.g. parsed from HTTP `Retry-After`).
    pub retry_after_ms: Option<u64>,
}

impl ErrorSignal {
    /// Classifies this error signal into a `RetryErrorClass`.
    pub fn classify(&self) -> RetryErrorClass {
        classify_error(self.status_code, self.error_code.as_deref(), &self.message)
    }
}

/// Classifies an HTTP status code, provider error code, and error message into a `RetryErrorClass`.
pub fn classify_error(
    status_code: Option<u16>,
    error_code: Option<&str>,
    message: &str,
) -> RetryErrorClass {
    let code_lc = error_code.unwrap_or("").to_ascii_lowercase();
    let msg_lc = message.to_ascii_lowercase();

    let matches_any = |patterns: &[&str]| -> bool {
        patterns
            .iter()
            .any(|p| code_lc.contains(p) || msg_lc.contains(p))
    };

    // 1. Context overflow (check before generic 400/fatal so providers returning 400 are handled).
    if status_code == Some(413)
        || matches_any(&[
            "context_length_exceeded",
            "context overflow",
            "context window",
            "maximum context length",
            "prompt is too long",
            "too many tokens",
            "token limit",
            "max_tokens_exceeded",
            "request_too_large",
        ])
    {
        return RetryErrorClass::ContextOverflow;
    }

    // 2. Authentication / token expiration.
    if status_code == Some(401)
        || matches_any(&[
            "unauthorized",
            "token_expired",
            "token expired",
            "expired_token",
            "invalid_api_key",
            "authentication_error",
            "auth_expired",
            "reauthenticate",
            "invalid_grant",
        ])
    {
        return RetryErrorClass::AuthExpired;
    }

    // 3. Transient rate limit / quota throttle.
    if status_code == Some(429)
        || matches_any(&[
            "rate_limit",
            "rate limit",
            "too many requests",
            "overloaded_error",
            "resource_exhausted",
            "throttling",
        ])
    {
        return RetryErrorClass::TransientRateLimit;
    }

    // 4. Network / transport timeout.
    if matches!(status_code, Some(408) | Some(504))
        || matches_any(&[
            "timeout",
            "timed out",
            "etimedout",
            "connection reset",
            "econnreset",
            "connection refused",
            "broken pipe",
            "dns",
            "unexpected eof",
            "network error",
            "temporarily unavailable",
        ])
    {
        return RetryErrorClass::NetworkTimeout;
    }

    // 5. Upstream 5xx server errors.
    if matches!(status_code, Some(500..=599))
        || matches_any(&[
            "internal server error",
            "bad gateway",
            "service unavailable",
            "server_error",
            "overloaded",
        ])
    {
        return RetryErrorClass::ServerError;
    }

    // 6. Everything else is non-retryable fatal (400, 403, 404, 422, schema errors, etc.).
    RetryErrorClass::Fatal
}

/// Configuration for `RetryBudget` backoff and global sliding-window retry-storm protection.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryConfig {
    /// Maximum retry attempts allowed per operation (excluding the initial request).
    pub max_attempts: u32,
    /// Base delay in milliseconds for the first exponential backoff retry.
    pub base_delay_ms: u64,
    /// Maximum delay in milliseconds for locally computed exponential backoff.
    pub max_delay_ms: u64,
    /// Exponential growth factor applied per attempt (e.g. `2.0`).
    pub backoff_multiplier: f64,
    /// Sliding window duration in milliseconds for the global retry token bucket.
    pub budget_window_ms: u64,
    /// Minimum retries permitted per window regardless of low request volume.
    pub min_retries_per_window: u64,
    /// Maximum fraction of requests in the window that may be retried (e.g. `0.20` = 20%).
    pub max_retry_ratio: f64,
    /// Hard ceiling on total retries permitted within a single sliding window.
    pub max_retries_per_window: u64,
    /// Upper clamp applied to server-supplied `retry_after_ms` hints.
    pub max_retry_after_ms: u64,
}

impl Default for RetryConfig {
    fn default() -> Self {
        Self {
            max_attempts: 4,
            base_delay_ms: 500,
            max_delay_ms: 30_000,
            backoff_multiplier: 2.0,
            budget_window_ms: 60_000,
            min_retries_per_window: 10,
            max_retry_ratio: 0.20,
            max_retries_per_window: 100,
            max_retry_after_ms: 120_000,
        }
    }
}

/// Actionable decision emitted by `RetryBudget`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "action")]
pub enum RetryDecision {
    /// Retry is approved after sleeping `delay_ms`.
    RetryAfter {
        delay_ms: u64,
        attempt: u32,
        error_class: RetryErrorClass,
        honored_server_hint: bool,
    },
    /// Prompt/context exceeded the model window; compact conversation before re-issuing.
    CompactContext {
        reason: String,
        error_class: RetryErrorClass,
    },
    /// Credentials expired or rejected; refresh auth / re-login before re-issuing.
    Reauthenticate {
        reason: String,
        error_class: RetryErrorClass,
    },
    /// Global retry token bucket is exhausted (retry-storm protection).
    ThrottledByBudget {
        retry_budget_reset_ms: u64,
        error_class: RetryErrorClass,
        reason: String,
    },
    /// Do not retry (fatal error or max attempts exhausted).
    Abort {
        reason: String,
        error_class: RetryErrorClass,
    },
}

/// Point-in-time telemetry snapshot of a `RetryBudget`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryStats {
    pub total_requests_in_window: u64,
    pub retries_used_in_window: u64,
    pub retries_allowed_in_window: u64,
    pub retries_remaining_in_window: u64,
    pub total_decisions: u64,
    pub total_retries_granted: u64,
    pub total_throttled: u64,
    pub total_compactions_recommended: u64,
    pub total_reauths_recommended: u64,
    pub total_aborts: u64,
    pub by_error_class: BTreeMap<String, u64>,
}

/// Sliding-window retry-budget scheduler and error classifier.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetryBudget {
    config: RetryConfig,
    request_timestamps_ms: VecDeque<u64>,
    retry_timestamps_ms: VecDeque<u64>,
    total_decisions: u64,
    total_retries_granted: u64,
    total_throttled: u64,
    total_compactions_recommended: u64,
    total_reauths_recommended: u64,
    total_aborts: u64,
    by_error_class: BTreeMap<String, u64>,
}

impl Default for RetryBudget {
    fn default() -> Self {
        Self::new(RetryConfig::default())
    }
}

impl RetryBudget {
    /// Creates a new `RetryBudget` with the supplied configuration.
    pub fn new(config: RetryConfig) -> Self {
        Self {
            config,
            request_timestamps_ms: VecDeque::new(),
            retry_timestamps_ms: VecDeque::new(),
            total_decisions: 0,
            total_retries_granted: 0,
            total_throttled: 0,
            total_compactions_recommended: 0,
            total_reauths_recommended: 0,
            total_aborts: 0,
            by_error_class: BTreeMap::new(),
        }
    }

    /// Returns the active `RetryConfig`.
    pub fn config(&self) -> &RetryConfig {
        &self.config
    }

    /// Records an outbound request at `now_ms` to feed the sliding-window retry-ratio budget.
    pub fn record_request(&mut self, now_ms: u64) {
        self.prune(now_ms);
        self.request_timestamps_ms.push_back(now_ms);
    }

    /// Prunes request and retry timestamps that have fallen outside `budget_window_ms`.
    pub fn prune(&mut self, now_ms: u64) {
        let window_ms = self.config.budget_window_ms;
        while let Some(&ts) = self.request_timestamps_ms.front() {
            if now_ms.saturating_sub(ts) >= window_ms {
                self.request_timestamps_ms.pop_front();
            } else {
                break;
            }
        }
        while let Some(&ts) = self.retry_timestamps_ms.front() {
            if now_ms.saturating_sub(ts) >= window_ms {
                self.retry_timestamps_ms.pop_front();
            } else {
                break;
            }
        }
    }

    /// Resets all sliding-window buckets and cumulative counters.
    pub fn reset(&mut self) {
        self.request_timestamps_ms.clear();
        self.retry_timestamps_ms.clear();
        self.total_decisions = 0;
        self.total_retries_granted = 0;
        self.total_throttled = 0;
        self.total_compactions_recommended = 0;
        self.total_reauths_recommended = 0;
        self.total_aborts = 0;
        self.by_error_class.clear();
    }

    /// Classifies `signal` and produces a `RetryDecision` for an operation that has already
    /// performed `prior_retries` retries at timestamp `now_ms`.
    pub fn evaluate(
        &mut self,
        signal: &ErrorSignal,
        prior_retries: u32,
        now_ms: u64,
    ) -> RetryDecision {
        let error_class = signal.classify();
        self.evaluate_classified(error_class, signal.retry_after_ms, prior_retries, now_ms)
    }

    /// Evaluates a pre-classified error against max-attempt limits and the global retry token bucket.
    pub fn evaluate_classified(
        &mut self,
        error_class: RetryErrorClass,
        retry_after_ms: Option<u64>,
        prior_retries: u32,
        now_ms: u64,
    ) -> RetryDecision {
        self.prune(now_ms);
        self.total_decisions = self.total_decisions.saturating_add(1);
        *self
            .by_error_class
            .entry(error_class.as_key().to_string())
            .or_insert(0) += 1;

        match error_class {
            RetryErrorClass::ContextOverflow => {
                self.total_compactions_recommended =
                    self.total_compactions_recommended.saturating_add(1);
                return RetryDecision::CompactContext {
                    reason: "context window exceeded; compact conversation history before retrying"
                        .to_string(),
                    error_class,
                };
            }
            RetryErrorClass::AuthExpired => {
                self.total_reauths_recommended = self.total_reauths_recommended.saturating_add(1);
                return RetryDecision::Reauthenticate {
                    reason: "authentication credentials expired or invalid; reauthenticate"
                        .to_string(),
                    error_class,
                };
            }
            RetryErrorClass::Fatal => {
                self.total_aborts = self.total_aborts.saturating_add(1);
                return RetryDecision::Abort {
                    reason: "non-retryable fatal error".to_string(),
                    error_class,
                };
            }
            RetryErrorClass::TransientRateLimit
            | RetryErrorClass::NetworkTimeout
            | RetryErrorClass::ServerError => {}
        }

        if prior_retries >= self.config.max_attempts {
            self.total_aborts = self.total_aborts.saturating_add(1);
            return RetryDecision::Abort {
                reason: format!(
                    "max retry attempts ({}) exhausted",
                    self.config.max_attempts
                ),
                error_class,
            };
        }

        let allowed = self.allowed_retries_for_count(self.request_timestamps_ms.len() as u64);
        let used = self.retry_timestamps_ms.len() as u64;
        if used >= allowed {
            self.total_throttled = self.total_throttled.saturating_add(1);
            let reset_ms = self
                .retry_timestamps_ms
                .front()
                .map(|oldest| {
                    oldest
                        .saturating_add(self.config.budget_window_ms)
                        .saturating_sub(now_ms)
                })
                .unwrap_or(self.config.budget_window_ms);
            return RetryDecision::ThrottledByBudget {
                retry_budget_reset_ms: reset_ms,
                error_class,
                reason: format!(
                    "global retry budget exhausted ({used}/{allowed} retries in {}ms window)",
                    self.config.budget_window_ms
                ),
            };
        }

        self.retry_timestamps_ms.push_back(now_ms);
        self.total_retries_granted = self.total_retries_granted.saturating_add(1);

        let (delay_ms, honored_server_hint) = match retry_after_ms {
            Some(hint_ms) => (hint_ms.min(self.config.max_retry_after_ms), true),
            None => (self.compute_backoff_ms(prior_retries), false),
        };

        RetryDecision::RetryAfter {
            delay_ms,
            attempt: prior_retries.saturating_add(1),
            error_class,
            honored_server_hint,
        }
    }

    /// Returns a read-only telemetry snapshot of the retry budget at `now_ms`.
    pub fn stats(&self, now_ms: u64) -> RetryStats {
        let window_ms = self.config.budget_window_ms;
        let total_requests_in_window = self
            .request_timestamps_ms
            .iter()
            .filter(|&&ts| now_ms.saturating_sub(ts) < window_ms)
            .count() as u64;
        let retries_used_in_window = self
            .retry_timestamps_ms
            .iter()
            .filter(|&&ts| now_ms.saturating_sub(ts) < window_ms)
            .count() as u64;
        let retries_allowed_in_window = self.allowed_retries_for_count(total_requests_in_window);
        let retries_remaining_in_window =
            retries_allowed_in_window.saturating_sub(retries_used_in_window);

        RetryStats {
            total_requests_in_window,
            retries_used_in_window,
            retries_allowed_in_window,
            retries_remaining_in_window,
            total_decisions: self.total_decisions,
            total_retries_granted: self.total_retries_granted,
            total_throttled: self.total_throttled,
            total_compactions_recommended: self.total_compactions_recommended,
            total_reauths_recommended: self.total_reauths_recommended,
            total_aborts: self.total_aborts,
            by_error_class: self.by_error_class.clone(),
        }
    }

    fn allowed_retries_for_count(&self, requests_in_window: u64) -> u64 {
        let ratio = if self.config.max_retry_ratio.is_finite() {
            self.config.max_retry_ratio.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let ratio_allowance = ((requests_in_window as f64) * ratio).floor() as u64;
        ratio_allowance
            .max(self.config.min_retries_per_window)
            .min(self.config.max_retries_per_window)
    }

    fn compute_backoff_ms(&self, prior_retries: u32) -> u64 {
        let multiplier = if self.config.backoff_multiplier.is_finite()
            && self.config.backoff_multiplier > 0.0
        {
            self.config.backoff_multiplier
        } else {
            1.0
        };
        let exp = prior_retries.min(30) as i32;
        let delay = (self.config.base_delay_ms as f64) * multiplier.powi(exp);
        if !delay.is_finite() {
            return self.config.max_delay_ms;
        }
        (delay.round() as u64).min(self.config.max_delay_ms)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn signal(
        status_code: Option<u16>,
        error_code: Option<&str>,
        message: &str,
        retry_after_ms: Option<u64>,
    ) -> ErrorSignal {
        ErrorSignal {
            status_code,
            error_code: error_code.map(str::to_string),
            message: message.to_string(),
            retry_after_ms,
        }
    }

    #[test]
    fn error_classification_covers_all_six_classes() {
        assert_eq!(
            classify_error(Some(429), None, "Too Many Requests"),
            RetryErrorClass::TransientRateLimit
        );
        assert_eq!(
            classify_error(None, Some("resource_exhausted"), "rate limit hit"),
            RetryErrorClass::TransientRateLimit
        );
        assert_eq!(
            classify_error(Some(504), None, "Gateway Timeout"),
            RetryErrorClass::NetworkTimeout
        );
        assert_eq!(
            classify_error(None, None, "connection reset by peer"),
            RetryErrorClass::NetworkTimeout
        );
        assert_eq!(
            classify_error(Some(503), None, "Service Unavailable"),
            RetryErrorClass::ServerError
        );
        assert_eq!(
            classify_error(
                Some(400),
                Some("context_length_exceeded"),
                "maximum context length is 200000 tokens"
            ),
            RetryErrorClass::ContextOverflow
        );
        assert_eq!(
            classify_error(Some(413), None, "Payload Too Large"),
            RetryErrorClass::ContextOverflow
        );
        assert_eq!(
            classify_error(Some(401), None, "Unauthorized"),
            RetryErrorClass::AuthExpired
        );
        assert_eq!(
            classify_error(None, Some("token_expired"), "OAuth token expired"),
            RetryErrorClass::AuthExpired
        );
        assert_eq!(
            classify_error(Some(400), Some("invalid_request"), "malformed JSON schema"),
            RetryErrorClass::Fatal
        );
    }

    #[test]
    fn retry_after_hint_takes_precedence_and_respects_ceiling() {
        let mut budget = RetryBudget::new(RetryConfig {
            base_delay_ms: 500,
            max_delay_ms: 10_000,
            max_retry_after_ms: 60_000,
            ..RetryConfig::default()
        });

        // Without hint -> exponential backoff: 500, 1000, 2000
        let d0 = budget.evaluate(&signal(Some(429), None, "rate limited", None), 0, 1_000);
        assert_eq!(
            d0,
            RetryDecision::RetryAfter {
                delay_ms: 500,
                attempt: 1,
                error_class: RetryErrorClass::TransientRateLimit,
                honored_server_hint: false,
            }
        );

        let d1 = budget.evaluate(&signal(Some(503), None, "unavailable", None), 1, 2_000);
        assert_eq!(
            d1,
            RetryDecision::RetryAfter {
                delay_ms: 1_000,
                attempt: 2,
                error_class: RetryErrorClass::ServerError,
                honored_server_hint: false,
            }
        );

        // With server Retry-After hint (17_500ms) -> honored even though > max_delay_ms (10_000ms)
        let d_hint = budget.evaluate(
            &signal(Some(429), None, "rate limited", Some(17_500)),
            0,
            3_000,
        );
        assert_eq!(
            d_hint,
            RetryDecision::RetryAfter {
                delay_ms: 17_500,
                attempt: 1,
                error_class: RetryErrorClass::TransientRateLimit,
                honored_server_hint: true,
            }
        );

        // Hint above max_retry_after_ms is clamped to 60_000ms
        let d_clamped = budget.evaluate(
            &signal(Some(429), None, "rate limited", Some(999_999)),
            0,
            4_000,
        );
        assert_eq!(
            d_clamped,
            RetryDecision::RetryAfter {
                delay_ms: 60_000,
                attempt: 1,
                error_class: RetryErrorClass::TransientRateLimit,
                honored_server_hint: true,
            }
        );
    }

    #[test]
    fn context_overflow_and_auth_expired_emit_targeted_recovery_decisions() {
        let mut budget = RetryBudget::default();

        let overflow = budget.evaluate(
            &signal(
                Some(400),
                Some("context_length_exceeded"),
                "prompt is too long",
                None,
            ),
            0,
            1_000,
        );
        assert!(matches!(
            overflow,
            RetryDecision::CompactContext {
                error_class: RetryErrorClass::ContextOverflow,
                ..
            }
        ));

        let auth = budget.evaluate(&signal(Some(401), None, "token expired", None), 0, 2_000);
        assert!(matches!(
            auth,
            RetryDecision::Reauthenticate {
                error_class: RetryErrorClass::AuthExpired,
                ..
            }
        ));

        let fatal = budget.evaluate(&signal(Some(404), None, "model not found", None), 0, 3_000);
        assert!(matches!(
            fatal,
            RetryDecision::Abort {
                error_class: RetryErrorClass::Fatal,
                ..
            }
        ));

        let stats = budget.stats(3_000);
        assert_eq!(stats.total_compactions_recommended, 1);
        assert_eq!(stats.total_reauths_recommended, 1);
        assert_eq!(stats.total_aborts, 1);
        assert_eq!(stats.retries_used_in_window, 0);
    }

    #[test]
    fn retry_storm_throttling_enforces_sliding_window_and_recovers() {
        let mut budget = RetryBudget::new(RetryConfig {
            max_attempts: 5,
            budget_window_ms: 10_000,
            min_retries_per_window: 2,
            max_retry_ratio: 0.20,
            max_retries_per_window: 3,
            ..RetryConfig::default()
        });

        let err = signal(Some(503), None, "Service Unavailable", None);

        // With 0 recorded requests, min_retries_per_window = 2 allows 2 retries.
        assert!(matches!(
            budget.evaluate(&err, 0, 1_000),
            RetryDecision::RetryAfter { .. }
        ));
        assert!(matches!(
            budget.evaluate(&err, 0, 2_000),
            RetryDecision::RetryAfter { .. }
        ));

        // 3rd retry in the same window is throttled; oldest retry was at t=1_000,
        // so reset is at 1_000 + 10_000 - 3_000 = 8_000ms.
        let throttled = budget.evaluate(&err, 0, 3_000);
        assert_eq!(
            throttled,
            RetryDecision::ThrottledByBudget {
                retry_budget_reset_ms: 8_000,
                error_class: RetryErrorClass::ServerError,
                reason: "global retry budget exhausted (2/2 retries in 10000ms window)".to_string(),
            }
        );

        // Recording 15 healthy requests raises ratio allowance to floor(15 * 0.20) = 3 (capped at max=3),
        // unlocking 1 more retry immediately.
        for i in 0..15 {
            budget.record_request(3_100 + i);
        }
        assert!(matches!(
            budget.evaluate(&err, 0, 4_000),
            RetryDecision::RetryAfter { .. }
        ));
        // 4th retry hits max_retries_per_window = 3.
        assert!(matches!(
            budget.evaluate(&err, 0, 4_500),
            RetryDecision::ThrottledByBudget { .. }
        ));

        // Once the sliding window advances past t=1_000 + 10_000 = 11_000, a token frees up.
        let recovered = budget.evaluate(&err, 0, 11_000);
        assert!(matches!(recovered, RetryDecision::RetryAfter { .. }));

        let stats = budget.stats(11_000);
        assert_eq!(stats.total_retries_granted, 4);
        assert_eq!(stats.total_throttled, 2);
        assert_eq!(stats.by_error_class.get("serverError"), Some(&6));
    }

    #[test]
    fn max_attempts_exhausted_aborts_without_consuming_budget() {
        let mut budget = RetryBudget::new(RetryConfig {
            max_attempts: 2,
            ..RetryConfig::default()
        });
        let err = signal(Some(502), None, "Bad Gateway", None);

        let decision = budget.evaluate(&err, 2, 5_000);
        assert!(matches!(
            decision,
            RetryDecision::Abort {
                error_class: RetryErrorClass::ServerError,
                ..
            }
        ));
        assert_eq!(budget.stats(5_000).retries_used_in_window, 0);
        assert_eq!(budget.stats(5_000).total_aborts, 1);
    }
}
