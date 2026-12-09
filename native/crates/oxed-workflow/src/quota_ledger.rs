//! Multi-provider 4-window quota and cost ledger (`QuotaLedger`).
//!
//! Tracks token usage and USD spend across rolling 5-hour, daily (24h), weekly (7d),
//! and monthly (30d) windows with provider/model pricing tables (input, output,
//! cache-read, and cache-write per 1M tokens), tiered budget alert evaluation
//! (`Ok`, `Warn80`, `SoftCap`, `HardCap`), and burn-rate exhaustion ETA estimation.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Rolling 5-hour window duration in milliseconds.
pub const WINDOW_5H_MS: u64 = 5 * 60 * 60 * 1_000;
/// Rolling 24-hour (daily) window duration in milliseconds.
pub const WINDOW_DAILY_MS: u64 = 24 * 60 * 60 * 1_000;
/// Rolling 7-day (weekly) window duration in milliseconds.
pub const WINDOW_WEEKLY_MS: u64 = 7 * 24 * 60 * 60 * 1_000;
/// Rolling 30-day (monthly) window duration in milliseconds.
pub const WINDOW_MONTHLY_MS: u64 = 30 * 24 * 60 * 60 * 1_000;

/// Identifier for one of the four rolling quota windows.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum QuotaWindowKind {
    FiveHour,
    Daily,
    Weekly,
    Monthly,
}

impl QuotaWindowKind {
    /// Returns all four window kinds in ascending duration order.
    pub const fn all() -> [QuotaWindowKind; 4] {
        [
            QuotaWindowKind::FiveHour,
            QuotaWindowKind::Daily,
            QuotaWindowKind::Weekly,
            QuotaWindowKind::Monthly,
        ]
    }

    /// Returns the rolling duration of this window in milliseconds.
    pub const fn duration_ms(self) -> u64 {
        match self {
            QuotaWindowKind::FiveHour => WINDOW_5H_MS,
            QuotaWindowKind::Daily => WINDOW_DAILY_MS,
            QuotaWindowKind::Weekly => WINDOW_WEEKLY_MS,
            QuotaWindowKind::Monthly => WINDOW_MONTHLY_MS,
        }
    }
}

/// Budget alert severity evaluated against configured window thresholds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BudgetAlertLevel {
    Ok,
    Warn80,
    SoftCap,
    HardCap,
}

impl BudgetAlertLevel {
    /// Returns `true` when spend or token usage has reached the hard cap.
    pub const fn is_hard_capped(self) -> bool {
        matches!(self, BudgetAlertLevel::HardCap)
    }

    /// Returns `true` for any alert level above `Ok`.
    pub const fn is_elevated(self) -> bool {
        !matches!(self, BudgetAlertLevel::Ok)
    }
}

/// Configured spend and token caps for a single rolling window.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowLimit {
    /// Soft USD cap that raises `BudgetAlertLevel::SoftCap`.
    pub soft_cap_usd: Option<f64>,
    /// Hard USD cap that raises `BudgetAlertLevel::HardCap`.
    pub hard_cap_usd: Option<f64>,
    /// Optional soft total-token cap for this window.
    pub soft_token_cap: Option<u64>,
    /// Optional hard total-token cap for this window.
    pub hard_token_cap: Option<u64>,
    /// Fraction of cap in `(0.0, 1.0]` at which `BudgetAlertLevel::Warn80` fires (default `0.80`).
    pub warn_ratio: f64,
}

impl Default for WindowLimit {
    fn default() -> Self {
        Self {
            soft_cap_usd: None,
            hard_cap_usd: None,
            soft_token_cap: None,
            hard_token_cap: None,
            warn_ratio: 0.80,
        }
    }
}

impl WindowLimit {
    /// Convenience constructor setting soft and hard USD caps with the default 80% warning ratio.
    pub fn usd_caps(soft_cap_usd: Option<f64>, hard_cap_usd: Option<f64>) -> Self {
        Self {
            soft_cap_usd,
            hard_cap_usd,
            ..Self::default()
        }
    }

    /// Convenience constructor setting only a hard USD cap with the default 80% warning ratio.
    pub fn hard_usd(hard_cap_usd: f64) -> Self {
        Self {
            hard_cap_usd: Some(hard_cap_usd),
            ..Self::default()
        }
    }

    /// Evaluates the alert level for the given window spend and total tokens.
    pub fn evaluate_alert(&self, cost_usd: f64, total_tokens: u64) -> BudgetAlertLevel {
        if let Some(hard_usd) = self.hard_cap_usd.filter(|v| v.is_finite() && *v > 0.0) {
            if cost_usd >= hard_usd {
                return BudgetAlertLevel::HardCap;
            }
        }
        if let Some(hard_tokens) = self.hard_token_cap.filter(|v| *v > 0) {
            if total_tokens >= hard_tokens {
                return BudgetAlertLevel::HardCap;
            }
        }

        if let Some(soft_usd) = self.soft_cap_usd.filter(|v| v.is_finite() && *v > 0.0) {
            if cost_usd >= soft_usd {
                return BudgetAlertLevel::SoftCap;
            }
        }
        if let Some(soft_tokens) = self.soft_token_cap.filter(|v| *v > 0) {
            if total_tokens >= soft_tokens {
                return BudgetAlertLevel::SoftCap;
            }
        }

        let ratio = if self.warn_ratio.is_finite() {
            self.warn_ratio.clamp(0.0, 1.0)
        } else {
            0.80
        };

        for cap in [self.soft_cap_usd, self.hard_cap_usd]
            .into_iter()
            .flatten()
            .filter(|v| v.is_finite() && *v > 0.0)
        {
            if cost_usd >= cap * ratio {
                return BudgetAlertLevel::Warn80;
            }
        }

        for cap in [self.soft_token_cap, self.hard_token_cap]
            .into_iter()
            .flatten()
            .filter(|v| *v > 0)
        {
            if (total_tokens as f64) >= (cap as f64) * ratio {
                return BudgetAlertLevel::Warn80;
            }
        }

        BudgetAlertLevel::Ok
    }

    /// Returns the primary USD ceiling used for utilization and exhaustion ETA calculations
    /// (`hard_cap_usd` if set and positive, otherwise `soft_cap_usd`).
    fn effective_usd_cap(&self) -> Option<f64> {
        self.hard_cap_usd
            .filter(|v| v.is_finite() && *v > 0.0)
            .or_else(|| self.soft_cap_usd.filter(|v| v.is_finite() && *v > 0.0))
    }
}

/// Pricing table entry for a provider/model pair in USD per 1,000,000 tokens.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelPricing {
    pub provider: String,
    pub model: String,
    pub input_per_million_usd: f64,
    pub output_per_million_usd: f64,
    pub cache_read_per_million_usd: f64,
    pub cache_write_per_million_usd: f64,
}

impl ModelPricing {
    /// Calculates the USD cost for the given token counts.
    pub fn calculate_cost_usd(
        &self,
        input_tokens: u64,
        output_tokens: u64,
        cache_read_tokens: u64,
        cache_write_tokens: u64,
    ) -> f64 {
        let raw = (input_tokens as f64) * self.input_per_million_usd
            + (output_tokens as f64) * self.output_per_million_usd
            + (cache_read_tokens as f64) * self.cache_read_per_million_usd
            + (cache_write_tokens as f64) * self.cache_write_per_million_usd;
        (raw / 1_000_000.0).max(0.0)
    }

    /// Returns a baseline set of built-in pricing entries for common providers and models.
    pub fn builtin_defaults() -> Vec<ModelPricing> {
        vec![
            ModelPricing {
                provider: "anthropic".to_string(),
                model: "claude-sonnet-4".to_string(),
                input_per_million_usd: 3.0,
                output_per_million_usd: 15.0,
                cache_read_per_million_usd: 0.30,
                cache_write_per_million_usd: 3.75,
            },
            ModelPricing {
                provider: "anthropic".to_string(),
                model: "claude-opus-4".to_string(),
                input_per_million_usd: 15.0,
                output_per_million_usd: 75.0,
                cache_read_per_million_usd: 1.50,
                cache_write_per_million_usd: 18.75,
            },
            ModelPricing {
                provider: "openai".to_string(),
                model: "gpt-4.1".to_string(),
                input_per_million_usd: 2.0,
                output_per_million_usd: 8.0,
                cache_read_per_million_usd: 0.50,
                cache_write_per_million_usd: 2.0,
            },
            ModelPricing {
                provider: "google".to_string(),
                model: "gemini-2.5-pro".to_string(),
                input_per_million_usd: 1.25,
                output_per_million_usd: 10.0,
                cache_read_per_million_usd: 0.3125,
                cache_write_per_million_usd: 1.25,
            },
        ]
    }
}

/// A single billable model invocation recorded in the quota ledger.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageRecord {
    pub timestamp_ms: u64,
    pub provider: String,
    pub model: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    /// Optional pre-computed USD cost override. When `None`, cost is computed from the pricing table.
    pub cost_usd_override: Option<f64>,
    /// Optional correlation identifier (request, session, or task ID).
    pub correlation_id: Option<String>,
}

impl UsageRecord {
    /// Returns the saturating sum of all token categories in this record.
    pub fn total_tokens(&self) -> u64 {
        self.input_tokens
            .saturating_add(self.output_tokens)
            .saturating_add(self.cache_read_tokens)
            .saturating_add(self.cache_write_tokens)
    }
}

/// Stored ledger entry pairing the original usage record with its resolved USD cost.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerEntry {
    pub record: UsageRecord,
    pub resolved_cost_usd: f64,
}

/// Aggregated usage, alert state, and burn-rate metrics for a single rolling quota window.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaWindow {
    pub kind: QuotaWindowKind,
    pub window_start_ms: u64,
    pub window_end_ms: u64,
    pub request_count: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub total_tokens: u64,
    pub cost_usd: f64,
    pub soft_cap_usd: Option<f64>,
    pub hard_cap_usd: Option<f64>,
    /// Percentage (`0.0..`) of the effective USD cap consumed, when a USD cap is configured.
    pub utilization_pct: Option<f64>,
    pub alert_level: BudgetAlertLevel,
    /// Observed spend rate in USD per second over the active span within this window.
    pub burn_rate_usd_per_sec: f64,
    /// Estimated seconds until the effective USD cap is exhausted at the current burn rate.
    /// `Some(0)` when already at or above the cap; `None` when no cap is set or burn rate is zero.
    pub estimated_exhaustion_secs: Option<u64>,
}

/// Four-window quota breakdown for a single provider.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderQuotaSummary {
    pub provider: String,
    pub five_hour: QuotaWindow,
    pub daily: QuotaWindow,
    pub weekly: QuotaWindow,
    pub monthly: QuotaWindow,
    pub highest_alert: BudgetAlertLevel,
}

/// Full multi-provider 4-window quota and cost snapshot at a specific timestamp.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaSnapshot {
    pub evaluated_at_ms: u64,
    pub five_hour: QuotaWindow,
    pub daily: QuotaWindow,
    pub weekly: QuotaWindow,
    pub monthly: QuotaWindow,
    pub highest_alert: BudgetAlertLevel,
    pub by_provider: BTreeMap<String, ProviderQuotaSummary>,
    pub total_records_retained: usize,
}

/// Multi-provider 4-window quota and cost ledger.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaLedger {
    pricing: BTreeMap<String, ModelPricing>,
    global_limits: BTreeMap<QuotaWindowKind, WindowLimit>,
    provider_limits: BTreeMap<String, BTreeMap<QuotaWindowKind, WindowLimit>>,
    entries: Vec<LedgerEntry>,
}

impl QuotaLedger {
    /// Creates an empty ledger with no pricing entries or limits configured.
    pub fn new() -> Self {
        Self::default()
    }

    /// Creates a ledger pre-populated with `ModelPricing::builtin_defaults()`.
    pub fn with_default_pricing() -> Self {
        let mut ledger = Self::new();
        for pricing in ModelPricing::builtin_defaults() {
            ledger.register_pricing(pricing);
        }
        ledger
    }

    /// Registers or replaces pricing for a `(provider, model)` pair (case-insensitive).
    pub fn register_pricing(&mut self, pricing: ModelPricing) {
        let key = pricing_key(&pricing.provider, &pricing.model);
        self.pricing.insert(key, pricing);
    }

    /// Looks up pricing for a `(provider, model)` pair (case-insensitive).
    pub fn pricing_for(&self, provider: &str, model: &str) -> Option<&ModelPricing> {
        self.pricing.get(&pricing_key(provider, model))
    }

    /// Sets a global budget limit for one of the four rolling windows.
    pub fn set_global_limit(&mut self, window: QuotaWindowKind, limit: WindowLimit) {
        self.global_limits.insert(window, limit);
    }

    /// Sets a provider-specific budget limit for one of the four rolling windows.
    pub fn set_provider_limit(
        &mut self,
        provider: impl AsRef<str>,
        window: QuotaWindowKind,
        limit: WindowLimit,
    ) {
        let key = provider.as_ref().to_ascii_lowercase();
        self.provider_limits
            .entry(key)
            .or_default()
            .insert(window, limit);
    }

    /// Records a usage event, resolving its USD cost from `cost_usd_override` or the pricing table.
    /// Returns the resolved USD cost.
    pub fn record_usage(&mut self, record: UsageRecord) -> f64 {
        let resolved_cost_usd = match record.cost_usd_override {
            Some(override_usd) if override_usd.is_finite() => override_usd.max(0.0),
            _ => self
                .pricing_for(&record.provider, &record.model)
                .map(|p| {
                    p.calculate_cost_usd(
                        record.input_tokens,
                        record.output_tokens,
                        record.cache_read_tokens,
                        record.cache_write_tokens,
                    )
                })
                .unwrap_or(0.0),
        };
        self.entries.push(LedgerEntry {
            record,
            resolved_cost_usd,
        });
        resolved_cost_usd
    }

    /// Returns all currently retained ledger entries.
    pub fn entries(&self) -> &[LedgerEntry] {
        &self.entries
    }

    /// Prunes entries older than the 30-day rolling window relative to `now_ms`.
    /// Returns the number of entries removed.
    pub fn prune_expired(&mut self, now_ms: u64) -> usize {
        let cutoff_ms = now_ms.saturating_sub(WINDOW_MONTHLY_MS);
        let before = self.entries.len();
        self.entries.retain(|e| e.record.timestamp_ms >= cutoff_ms);
        before - self.entries.len()
    }

    /// Computes a full 4-window global and per-provider quota snapshot at `now_ms`.
    pub fn snapshot(&self, now_ms: u64) -> QuotaSnapshot {
        let five_hour = self.aggregate_window(QuotaWindowKind::FiveHour, None, now_ms);
        let daily = self.aggregate_window(QuotaWindowKind::Daily, None, now_ms);
        let weekly = self.aggregate_window(QuotaWindowKind::Weekly, None, now_ms);
        let monthly = self.aggregate_window(QuotaWindowKind::Monthly, None, now_ms);

        let mut provider_keys: BTreeMap<String, ()> = BTreeMap::new();
        for entry in &self.entries {
            provider_keys.insert(entry.record.provider.to_ascii_lowercase(), ());
        }
        for provider in self.provider_limits.keys() {
            provider_keys.insert(provider.clone(), ());
        }

        let mut by_provider = BTreeMap::new();
        let mut highest_alert = [
            five_hour.alert_level,
            daily.alert_level,
            weekly.alert_level,
            monthly.alert_level,
        ]
        .into_iter()
        .max()
        .unwrap_or(BudgetAlertLevel::Ok);

        for provider in provider_keys.into_keys() {
            let summary = self.provider_snapshot(&provider, now_ms);
            if summary.highest_alert > highest_alert {
                highest_alert = summary.highest_alert;
            }
            by_provider.insert(provider, summary);
        }

        QuotaSnapshot {
            evaluated_at_ms: now_ms,
            five_hour,
            daily,
            weekly,
            monthly,
            highest_alert,
            by_provider,
            total_records_retained: self.entries.len(),
        }
    }

    /// Computes the 4-window quota summary for a specific provider (case-insensitive) at `now_ms`.
    pub fn provider_snapshot(&self, provider: &str, now_ms: u64) -> ProviderQuotaSummary {
        let key = provider.to_ascii_lowercase();
        let five_hour = self.aggregate_window(QuotaWindowKind::FiveHour, Some(&key), now_ms);
        let daily = self.aggregate_window(QuotaWindowKind::Daily, Some(&key), now_ms);
        let weekly = self.aggregate_window(QuotaWindowKind::Weekly, Some(&key), now_ms);
        let monthly = self.aggregate_window(QuotaWindowKind::Monthly, Some(&key), now_ms);
        let highest_alert = [
            five_hour.alert_level,
            daily.alert_level,
            weekly.alert_level,
            monthly.alert_level,
        ]
        .into_iter()
        .max()
        .unwrap_or(BudgetAlertLevel::Ok);

        ProviderQuotaSummary {
            provider: key,
            five_hour,
            daily,
            weekly,
            monthly,
            highest_alert,
        }
    }

    /// Evaluates the highest active `BudgetAlertLevel` across global and (optionally) provider windows.
    pub fn evaluate_alert(&self, provider: Option<&str>, now_ms: u64) -> BudgetAlertLevel {
        let mut highest = BudgetAlertLevel::Ok;
        for kind in QuotaWindowKind::all() {
            let global_win = self.aggregate_window(kind, None, now_ms);
            if global_win.alert_level > highest {
                highest = global_win.alert_level;
            }
            if let Some(p) = provider {
                let p_key = p.to_ascii_lowercase();
                let provider_win = self.aggregate_window(kind, Some(&p_key), now_ms);
                if provider_win.alert_level > highest {
                    highest = provider_win.alert_level;
                }
            }
        }
        highest
    }

    /// Returns `true` if any global window or (when provided) provider window is at `HardCap`.
    pub fn is_hard_capped(&self, provider: Option<&str>, now_ms: u64) -> bool {
        self.evaluate_alert(provider, now_ms).is_hard_capped()
    }

    fn aggregate_window(
        &self,
        kind: QuotaWindowKind,
        provider_key: Option<&str>,
        now_ms: u64,
    ) -> QuotaWindow {
        let duration_ms = kind.duration_ms();
        let window_start_ms = now_ms.saturating_sub(duration_ms);
        let limit = match provider_key {
            Some(p) => self
                .provider_limits
                .get(p)
                .and_then(|m| m.get(&kind))
                .copied()
                .unwrap_or_default(),
            None => self.global_limits.get(&kind).copied().unwrap_or_default(),
        };

        let mut request_count: u64 = 0;
        let mut input_tokens: u64 = 0;
        let mut output_tokens: u64 = 0;
        let mut cache_read_tokens: u64 = 0;
        let mut cache_write_tokens: u64 = 0;
        let mut cost_usd: f64 = 0.0;
        let mut earliest_ts_ms: Option<u64> = None;

        for entry in &self.entries {
            let ts = entry.record.timestamp_ms;
            if ts < window_start_ms || ts > now_ms {
                continue;
            }
            if let Some(target_provider) = provider_key {
                if !entry.record.provider.eq_ignore_ascii_case(target_provider) {
                    continue;
                }
            }

            request_count = request_count.saturating_add(1);
            input_tokens = input_tokens.saturating_add(entry.record.input_tokens);
            output_tokens = output_tokens.saturating_add(entry.record.output_tokens);
            cache_read_tokens = cache_read_tokens.saturating_add(entry.record.cache_read_tokens);
            cache_write_tokens = cache_write_tokens.saturating_add(entry.record.cache_write_tokens);
            cost_usd += entry.resolved_cost_usd;

            earliest_ts_ms = Some(match earliest_ts_ms {
                Some(prev) => prev.min(ts),
                None => ts,
            });
        }

        let total_tokens = input_tokens
            .saturating_add(output_tokens)
            .saturating_add(cache_read_tokens)
            .saturating_add(cache_write_tokens);

        let alert_level = limit.evaluate_alert(cost_usd, total_tokens);
        let effective_cap = limit.effective_usd_cap();
        let utilization_pct = effective_cap.map(|cap| (cost_usd / cap) * 100.0);

        let burn_rate_usd_per_sec = if cost_usd > 0.0 {
            let elapsed_ms = match earliest_ts_ms {
                Some(earliest) if now_ms > earliest => now_ms - earliest,
                _ => duration_ms,
            };
            cost_usd / ((elapsed_ms as f64) / 1_000.0)
        } else {
            0.0
        };

        let estimated_exhaustion_secs = match effective_cap {
            Some(cap) if cost_usd >= cap => Some(0),
            Some(cap) if burn_rate_usd_per_sec > 0.0 => {
                let remaining = cap - cost_usd;
                let secs = (remaining / burn_rate_usd_per_sec).round();
                if secs.is_finite() && secs >= 0.0 {
                    Some(secs as u64)
                } else {
                    None
                }
            }
            _ => None,
        };

        QuotaWindow {
            kind,
            window_start_ms,
            window_end_ms: now_ms,
            request_count,
            input_tokens,
            output_tokens,
            cache_read_tokens,
            cache_write_tokens,
            total_tokens,
            cost_usd,
            soft_cap_usd: limit.soft_cap_usd,
            hard_cap_usd: limit.hard_cap_usd,
            utilization_pct,
            alert_level,
            burn_rate_usd_per_sec,
            estimated_exhaustion_secs,
        }
    }
}

fn pricing_key(provider: &str, model: &str) -> String {
    format!(
        "{}:{}",
        provider.to_ascii_lowercase(),
        model.to_ascii_lowercase()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR_MS: u64 = 60 * 60 * 1_000;
    const DAY_MS: u64 = 24 * HOUR_MS;

    fn make_record(
        timestamp_ms: u64,
        provider: &str,
        model: &str,
        input_tokens: u64,
        output_tokens: u64,
        cache_read_tokens: u64,
        cache_write_tokens: u64,
    ) -> UsageRecord {
        UsageRecord {
            timestamp_ms,
            provider: provider.to_string(),
            model: model.to_string(),
            input_tokens,
            output_tokens,
            cache_read_tokens,
            cache_write_tokens,
            cost_usd_override: None,
            correlation_id: None,
        }
    }

    #[test]
    fn cache_token_pricing_math_is_exact() {
        let pricing = ModelPricing {
            provider: "anthropic".to_string(),
            model: "claude-sonnet-4".to_string(),
            input_per_million_usd: 3.0,
            output_per_million_usd: 15.0,
            cache_read_per_million_usd: 0.30,
            cache_write_per_million_usd: 3.75,
        };

        // 500k input = $1.50
        // 100k output = $1.50
        // 2M cache read = $0.60
        // 400k cache write = $1.50
        // Total = $5.10
        let cost = pricing.calculate_cost_usd(500_000, 100_000, 2_000_000, 400_000);
        assert!((cost - 5.10).abs() < 1e-9, "expected 5.10, got {cost}");

        let mut ledger = QuotaLedger::new();
        ledger.register_pricing(pricing);
        let recorded = ledger.record_usage(make_record(
            10_000,
            "Anthropic",
            "CLAUDE-SONNET-4",
            500_000,
            100_000,
            2_000_000,
            400_000,
        ));
        assert!((recorded - 5.10).abs() < 1e-9);
    }

    #[test]
    fn four_window_rolling_aggregation_partitions_correctly() {
        let now_ms = 40 * DAY_MS;
        let mut ledger = QuotaLedger::with_default_pricing();

        // 1. Inside 5h window (2h ago): $1.00
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(1.0),
            ..make_record(now_ms - 2 * HOUR_MS, "anthropic", "claude-sonnet-4", 1_000, 500, 0, 0)
        });
        // 2. Outside 5h, inside daily (10h ago): $2.00
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(2.0),
            ..make_record(now_ms - 10 * HOUR_MS, "anthropic", "claude-sonnet-4", 2_000, 1_000, 0, 0)
        });
        // 3. Outside daily, inside weekly (3d ago): $4.00
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(4.0),
            ..make_record(now_ms - 3 * DAY_MS, "openai", "gpt-4.1", 4_000, 2_000, 0, 0)
        });
        // 4. Outside weekly, inside monthly (20d ago): $8.00
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(8.0),
            ..make_record(now_ms - 20 * DAY_MS, "google", "gemini-2.5-pro", 8_000, 4_000, 0, 0)
        });
        // 5. Outside monthly (35d ago): $16.00 — excluded from all 4 windows
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(16.0),
            ..make_record(now_ms - 35 * DAY_MS, "openai", "gpt-4.1", 16_000, 8_000, 0, 0)
        });

        let snap = ledger.snapshot(now_ms);
        assert_eq!(snap.five_hour.request_count, 1);
        assert!((snap.five_hour.cost_usd - 1.0).abs() < 1e-9);
        assert_eq!(snap.five_hour.total_tokens, 1_500);

        assert_eq!(snap.daily.request_count, 2);
        assert!((snap.daily.cost_usd - 3.0).abs() < 1e-9);
        assert_eq!(snap.daily.total_tokens, 4_500);

        assert_eq!(snap.weekly.request_count, 3);
        assert!((snap.weekly.cost_usd - 7.0).abs() < 1e-9);
        assert_eq!(snap.weekly.total_tokens, 10_500);

        assert_eq!(snap.monthly.request_count, 4);
        assert!((snap.monthly.cost_usd - 15.0).abs() < 1e-9);
        assert_eq!(snap.monthly.total_tokens, 22_500);

        // Per-provider isolation check
        let anthropic = snap.by_provider.get("anthropic").expect("anthropic summary");
        assert!((anthropic.daily.cost_usd - 3.0).abs() < 1e-9);
        assert!((anthropic.monthly.cost_usd - 3.0).abs() < 1e-9);

        let openai = snap.by_provider.get("openai").expect("openai summary");
        assert!((openai.daily.cost_usd - 0.0).abs() < 1e-9);
        assert!((openai.weekly.cost_usd - 4.0).abs() < 1e-9);
        assert!((openai.monthly.cost_usd - 4.0).abs() < 1e-9);
    }

    #[test]
    fn alert_thresholds_cover_ok_warn80_soft_cap_and_hard_cap() {
        let now_ms = 10 * HOUR_MS;
        let mut ledger = QuotaLedger::new();
        ledger.set_global_limit(
            QuotaWindowKind::Daily,
            WindowLimit::usd_caps(Some(90.0), Some(100.0)),
        );

        // $50 -> Ok (below 80% of 90 = 72)
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(50.0),
            ..make_record(now_ms - 1_000, "anthropic", "claude-sonnet-4", 100, 100, 0, 0)
        });
        assert_eq!(ledger.evaluate_alert(None, now_ms), BudgetAlertLevel::Ok);
        assert!(!ledger.is_hard_capped(None, now_ms));

        // +$25 = $75 -> Warn80 (>= 72, < 90)
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(25.0),
            ..make_record(now_ms - 500, "anthropic", "claude-sonnet-4", 100, 100, 0, 0)
        });
        assert_eq!(
            ledger.evaluate_alert(None, now_ms),
            BudgetAlertLevel::Warn80
        );

        // +$15 = $90 -> SoftCap
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(15.0),
            ..make_record(now_ms - 200, "anthropic", "claude-sonnet-4", 100, 100, 0, 0)
        });
        assert_eq!(
            ledger.evaluate_alert(None, now_ms),
            BudgetAlertLevel::SoftCap
        );

        // +$10 = $100 -> HardCap
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(10.0),
            ..make_record(now_ms - 100, "anthropic", "claude-sonnet-4", 100, 100, 0, 0)
        });
        assert_eq!(
            ledger.evaluate_alert(None, now_ms),
            BudgetAlertLevel::HardCap
        );
        assert!(ledger.is_hard_capped(None, now_ms));
    }

    #[test]
    fn provider_hard_cap_surfaces_in_snapshot_and_provider_check() {
        let now_ms = 10 * HOUR_MS;
        let mut ledger = QuotaLedger::new();
        ledger.set_provider_limit("openai", QuotaWindowKind::FiveHour, WindowLimit::hard_usd(10.0));

        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(8.0),
            ..make_record(now_ms - 60_000, "openai", "gpt-4.1", 1_000, 500, 0, 0)
        });
        assert_eq!(
            ledger.evaluate_alert(Some("openai"), now_ms),
            BudgetAlertLevel::Warn80
        );
        assert_eq!(
            ledger.evaluate_alert(Some("anthropic"), now_ms),
            BudgetAlertLevel::Ok
        );

        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(2.5),
            ..make_record(now_ms - 10_000, "openai", "gpt-4.1", 1_000, 500, 0, 0)
        });
        assert!(ledger.is_hard_capped(Some("openai"), now_ms));
        assert!(!ledger.is_hard_capped(Some("anthropic"), now_ms));

        let snap = ledger.snapshot(now_ms);
        assert_eq!(snap.highest_alert, BudgetAlertLevel::HardCap);
        assert_eq!(
            snap.by_provider["openai"].five_hour.estimated_exhaustion_secs,
            Some(0)
        );
    }

    #[test]
    fn burn_rate_eta_estimates_time_to_exhaustion() {
        let mut ledger = QuotaLedger::new();
        ledger.set_global_limit(QuotaWindowKind::FiveHour, WindowLimit::hard_usd(10.0));

        // Spend $2.00 over 120 seconds (burn rate = $1.00 / 60s = $0.016667/s).
        // Remaining budget = $8.00 => ETA = 480 seconds.
        let t0 = 1_000_000;
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(1.0),
            ..make_record(t0, "anthropic", "claude-sonnet-4", 1_000, 1_000, 0, 0)
        });
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(1.0),
            ..make_record(t0 + 60_000, "anthropic", "claude-sonnet-4", 1_000, 1_000, 0, 0)
        });

        let snap = ledger.snapshot(t0 + 120_000);
        let win = &snap.five_hour;
        assert!((win.burn_rate_usd_per_sec - (2.0 / 120.0)).abs() < 1e-9);
        assert_eq!(win.estimated_exhaustion_secs, Some(480));
        assert!((win.utilization_pct.unwrap() - 20.0).abs() < 1e-9);
    }

    #[test]
    fn prune_expired_removes_entries_older_than_monthly_window() {
        let now_ms = 50 * DAY_MS;
        let mut ledger = QuotaLedger::new();
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(1.0),
            ..make_record(now_ms - 31 * DAY_MS, "openai", "gpt-4.1", 10, 10, 0, 0)
        });
        ledger.record_usage(UsageRecord {
            cost_usd_override: Some(2.0),
            ..make_record(now_ms - 5 * DAY_MS, "openai", "gpt-4.1", 10, 10, 0, 0)
        });

        let removed = ledger.prune_expired(now_ms);
        assert_eq!(removed, 1);
        assert_eq!(ledger.entries().len(), 1);
    }
}
