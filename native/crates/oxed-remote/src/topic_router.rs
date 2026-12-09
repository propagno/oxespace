//! Deterministic topic subscription and pub/sub fan-out router (`oxed-remote`).
//!
//! Features:
//! - Exact topics (`workspace:w1`), single-segment wildcards (`thread:*:events`),
//!   and prefix wildcards (`workspace:*`).
//! - Per-subscriber bounded queues (`max_queue_len`) with drop-oldest backpressure
//!   tracking (`dropped_count`).
//! - Scope/ACL enforcement (`SubscriberScope`) that silently filters unauthorized topics.
//! - Coalescing snapshot delivery (`publish_coalesced`) that replaces pending events
//!   sharing the same coalescing key in place without dropping unrelated queued events.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

/// Validates that a concrete topic is non-empty, contains no wildcard `*`,
/// and has no empty colon-delimited segments.
pub fn is_valid_topic(topic: &str) -> bool {
    if topic.is_empty() {
        return false;
    }
    topic
        .split(':')
        .all(|seg| !seg.is_empty() && seg != "*" && !seg.contains('*'))
}

/// Validates that a topic subscription pattern is non-empty, has no empty
/// colon-delimited segments, and only uses `*` as a standalone segment.
pub fn is_valid_topic_pattern(pattern: &str) -> bool {
    if pattern.is_empty() {
        return false;
    }
    pattern
        .split(':')
        .all(|seg| !seg.is_empty() && (seg == "*" || !seg.contains('*')))
}

/// Matches a concrete `topic` against a subscription `pattern`.
///
/// Rules:
/// - Exact topic (`workspace:w1`): matches only `workspace:w1`.
/// - Single-segment wildcard (`thread:*:events`): `*` in a non-final position matches
///   exactly one non-empty colon-separated segment.
/// - Prefix wildcard (`workspace:*`, `workspace:w1:*`, or `*`): a trailing `*` segment
///   matches one or more remaining segments.
pub fn topic_matches(pattern: &str, topic: &str) -> bool {
    if !is_valid_topic_pattern(pattern) || !is_valid_topic(topic) {
        return false;
    }

    let pat_segs: Vec<&str> = pattern.split(':').collect();
    let topic_segs: Vec<&str> = topic.split(':').collect();

    if pat_segs.last() == Some(&"*") {
        let prefix_len = pat_segs.len() - 1;
        // Trailing `*` must match at least one segment.
        if topic_segs.len() < pat_segs.len() {
            return false;
        }
        for i in 0..prefix_len {
            if pat_segs[i] != "*" && pat_segs[i] != topic_segs[i] {
                return false;
            }
        }
        true
    } else {
        if pat_segs.len() != topic_segs.len() {
            return false;
        }
        pat_segs
            .iter()
            .zip(topic_segs.iter())
            .all(|(&p, &t)| p == "*" || p == t)
    }
}

/// Extracts a workspace ID from a `workspace:<id>` or `workspace:<id>:...` topic.
fn extract_workspace_from_topic(topic: &str) -> Option<&str> {
    let mut parts = topic.split(':');
    if parts.next() == Some("workspace") {
        parts.next().filter(|seg| !seg.is_empty())
    } else {
        None
    }
}

/// Checks whether a concrete `topic` satisfies a single ACL prefix or pattern entry.
fn acl_prefix_matches(allowed: &str, topic: &str) -> bool {
    if allowed.is_empty() {
        return false;
    }
    if allowed.contains('*') {
        return topic_matches(allowed, topic);
    }
    if allowed.ends_with(':') {
        topic.starts_with(allowed) && topic.len() > allowed.len()
    } else {
        topic == allowed
            || (topic.starts_with(allowed) && topic.as_bytes().get(allowed.len()) == Some(&b':'))
    }
}

/// Access-control scope assigned to a subscriber.
///
/// Unauthorized events are silently filtered during fan-out.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SubscriberScope {
    /// When `Some`, only events belonging to one of these workspace IDs are delivered.
    /// When `None`, workspace-level filtering is disabled.
    pub allowed_workspaces: Option<BTreeSet<String>>,
    /// When `Some`, only topics matching at least one prefix or wildcard pattern are delivered.
    /// When `None`, topic-prefix filtering is disabled.
    pub allowed_topic_prefixes: Option<BTreeSet<String>>,
}

impl SubscriberScope {
    /// Creates an unrestricted scope that allows all workspaces and topic prefixes.
    pub fn allow_all() -> Self {
        Self {
            allowed_workspaces: None,
            allowed_topic_prefixes: None,
        }
    }

    /// Creates a scope restricted to specific workspace IDs and/or topic prefixes.
    pub fn restricted(
        allowed_workspaces: Option<BTreeSet<String>>,
        allowed_topic_prefixes: Option<BTreeSet<String>>,
    ) -> Self {
        Self {
            allowed_workspaces,
            allowed_topic_prefixes,
        }
    }

    /// Creates a scope restricted to the given workspace IDs.
    pub fn with_workspaces<I, S>(workspaces: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        Self {
            allowed_workspaces: Some(workspaces.into_iter().map(Into::into).collect()),
            allowed_topic_prefixes: None,
        }
    }

    /// Creates a scope restricted to the given topic prefixes or wildcard patterns.
    pub fn with_topic_prefixes<I, S>(prefixes: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        Self {
            allowed_workspaces: None,
            allowed_topic_prefixes: Some(prefixes.into_iter().map(Into::into).collect()),
        }
    }

    /// Returns `true` if this scope authorizes delivery of `topic` (with optional `workspace_id`).
    pub fn allows(&self, topic: &str, workspace_id: Option<&str>) -> bool {
        if !is_valid_topic(topic) {
            return false;
        }

        if let Some(allowed_ws) = &self.allowed_workspaces {
            let effective_ws = workspace_id.or_else(|| extract_workspace_from_topic(topic));
            match effective_ws {
                Some(ws) if allowed_ws.contains(ws) => {}
                _ => return false,
            }
        }

        if let Some(allowed_prefixes) = &self.allowed_topic_prefixes {
            if !allowed_prefixes
                .iter()
                .any(|prefix| acl_prefix_matches(prefix, topic))
            {
                return false;
            }
        }

        true
    }
}

/// A single routed event placed into a subscriber's bounded queue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoutedEvent {
    pub seq: u64,
    pub topic: String,
    pub payload: String,
    pub workspace_id: Option<String>,
    pub coalescing_key: Option<String>,
    pub published_at_ms: u64,
}

/// Result summary of a single `publish` or `publish_coalesced` call.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PublishReport {
    pub seq: u64,
    pub delivered: usize,
    pub coalesced: usize,
    pub dropped: usize,
    pub filtered_by_acl: usize,
}

/// Point-in-time health and backpressure snapshot for a subscriber.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubscriberStats {
    pub subscriber_id: String,
    pub subscription_count: usize,
    pub queued_len: usize,
    pub max_queue_len: usize,
    pub delivered_count: u64,
    pub coalesced_count: u64,
    pub dropped_count: u64,
}

#[derive(Debug)]
struct SubscriberState {
    scope: SubscriberScope,
    max_queue_len: usize,
    subscriptions: BTreeSet<String>,
    queue: VecDeque<RoutedEvent>,
    delivered_count: u64,
    coalesced_count: u64,
    dropped_count: u64,
}

impl SubscriberState {
    fn new(scope: SubscriberScope, max_queue_len: usize) -> Self {
        Self {
            scope,
            max_queue_len: max_queue_len.max(1),
            subscriptions: BTreeSet::new(),
            queue: VecDeque::new(),
            delivered_count: 0,
            coalesced_count: 0,
            dropped_count: 0,
        }
    }

    fn matches_any_subscription(&self, topic: &str) -> bool {
        self.subscriptions
            .iter()
            .any(|pattern| topic_matches(pattern, topic))
    }

    /// Enqueues an event, coalescing in place when `coalescing_key` matches a pending event
    /// on the same topic, or dropping the oldest queued event when full.
    /// Returns `(was_coalesced, was_dropped)`.
    fn enqueue(&mut self, event: RoutedEvent) -> (bool, bool) {
        if let Some(ref key) = event.coalescing_key {
            if let Some(existing) = self.queue.iter_mut().find(|queued| {
                queued.topic == event.topic && queued.coalescing_key.as_deref() == Some(key.as_str())
            }) {
                *existing = event;
                self.coalesced_count = self.coalesced_count.saturating_add(1);
                return (true, false);
            }
        }

        let mut dropped = false;
        if self.queue.len() >= self.max_queue_len {
            self.queue.pop_front();
            self.dropped_count = self.dropped_count.saturating_add(1);
            dropped = true;
        }

        self.queue.push_back(event);
        self.delivered_count = self.delivered_count.saturating_add(1);
        (false, dropped)
    }
}

/// Deterministic pub/sub topic router with wildcard matching, ACL filtering,
/// drop-oldest bounded queues, and in-place snapshot coalescing.
#[derive(Debug)]
pub struct TopicRouter {
    default_max_queue_len: usize,
    max_subscriptions_per_subscriber: usize,
    next_seq: u64,
    subscribers: BTreeMap<String, SubscriberState>,
}

impl TopicRouter {
    /// Creates a new `TopicRouter` with default per-subscriber queue capacity
    /// and subscription limit.
    pub fn new(default_max_queue_len: usize, max_subscriptions_per_subscriber: usize) -> Self {
        Self {
            default_max_queue_len: default_max_queue_len.max(1),
            max_subscriptions_per_subscriber: max_subscriptions_per_subscriber.max(1),
            next_seq: 1,
            subscribers: BTreeMap::new(),
        }
    }

    /// Registers a subscriber with an ACL scope and optional queue capacity override.
    /// Re-registering an existing subscriber updates its scope and queue cap while
    /// preserving subscriptions (trimming oldest queued events if the new cap is smaller).
    pub fn register_subscriber(
        &mut self,
        subscriber_id: &str,
        scope: SubscriberScope,
        max_queue_len: Option<usize>,
    ) {
        let cap = max_queue_len.unwrap_or(self.default_max_queue_len).max(1);
        if let Some(existing) = self.subscribers.get_mut(subscriber_id) {
            existing.scope = scope;
            existing.max_queue_len = cap;
            while existing.queue.len() > cap {
                existing.queue.pop_front();
                existing.dropped_count = existing.dropped_count.saturating_add(1);
            }
        } else {
            self.subscribers
                .insert(subscriber_id.to_string(), SubscriberState::new(scope, cap));
        }
    }

    /// Removes a subscriber and discards its queued events.
    pub fn unregister_subscriber(&mut self, subscriber_id: &str) -> bool {
        self.subscribers.remove(subscriber_id).is_some()
    }

    /// Updates a subscriber's ACL scope. Returns `false` if the subscriber is unknown.
    pub fn update_scope(&mut self, subscriber_id: &str, scope: SubscriberScope) -> bool {
        if let Some(sub) = self.subscribers.get_mut(subscriber_id) {
            sub.scope = scope;
            true
        } else {
            false
        }
    }

    /// Adds a topic subscription pattern for an existing subscriber.
    /// Returns `Ok(true)` if newly added, `Ok(false)` if already subscribed.
    pub fn subscribe(&mut self, subscriber_id: &str, pattern: &str) -> Result<bool, &'static str> {
        if !is_valid_topic_pattern(pattern) {
            return Err("invalid_topic_pattern");
        }
        let sub = self
            .subscribers
            .get_mut(subscriber_id)
            .ok_or("unknown_subscriber")?;
        if sub.subscriptions.contains(pattern) {
            return Ok(false);
        }
        if sub.subscriptions.len() >= self.max_subscriptions_per_subscriber {
            return Err("subscription_limit_exceeded");
        }
        sub.subscriptions.insert(pattern.to_string());
        Ok(true)
    }

    /// Removes a topic subscription pattern for a subscriber.
    pub fn unsubscribe(&mut self, subscriber_id: &str, pattern: &str) -> bool {
        self.subscribers
            .get_mut(subscriber_id)
            .map(|sub| sub.subscriptions.remove(pattern))
            .unwrap_or(false)
    }

    /// Publishes an event to all matching, ACL-authorized subscribers in deterministic order.
    pub fn publish(
        &mut self,
        topic: &str,
        payload: impl Into<String>,
        workspace_id: Option<String>,
        now_ms: u64,
    ) -> PublishReport {
        self.publish_internal(topic, payload.into(), workspace_id, None, now_ms)
    }

    /// Publishes a coalescing snapshot event. If a matching subscriber already has a
    /// pending queued event with the same `(topic, coalescing_key)`, that event is replaced
    /// in place instead of appending a duplicate.
    pub fn publish_coalesced(
        &mut self,
        topic: &str,
        coalescing_key: impl Into<String>,
        payload: impl Into<String>,
        workspace_id: Option<String>,
        now_ms: u64,
    ) -> PublishReport {
        let key = coalescing_key.into();
        let coalescing_key = if key.is_empty() { None } else { Some(key) };
        self.publish_internal(topic, payload.into(), workspace_id, coalescing_key, now_ms)
    }

    fn publish_internal(
        &mut self,
        topic: &str,
        payload: String,
        workspace_id: Option<String>,
        coalescing_key: Option<String>,
        now_ms: u64,
    ) -> PublishReport {
        if !is_valid_topic(topic) {
            return PublishReport::default();
        }

        let seq = self.next_seq;
        self.next_seq = self.next_seq.saturating_add(1);

        let mut report = PublishReport {
            seq,
            ..PublishReport::default()
        };

        for sub in self.subscribers.values_mut() {
            if !sub.matches_any_subscription(topic) {
                continue;
            }
            if !sub.scope.allows(topic, workspace_id.as_deref()) {
                report.filtered_by_acl += 1;
                continue;
            }

            let event = RoutedEvent {
                seq,
                topic: topic.to_string(),
                payload: payload.clone(),
                workspace_id: workspace_id.clone(),
                coalescing_key: coalescing_key.clone(),
                published_at_ms: now_ms,
            };

            let (coalesced, dropped) = sub.enqueue(event);
            if coalesced {
                report.coalesced += 1;
            } else {
                report.delivered += 1;
            }
            if dropped {
                report.dropped += 1;
            }
        }

        report
    }

    /// Drains all pending events for a subscriber in FIFO order.
    pub fn drain_subscriber(&mut self, subscriber_id: &str) -> Vec<RoutedEvent> {
        self.subscribers
            .get_mut(subscriber_id)
            .map(|sub| sub.queue.drain(..).collect())
            .unwrap_or_default()
    }

    /// Pops the oldest pending event for a subscriber.
    pub fn pop_event(&mut self, subscriber_id: &str) -> Option<RoutedEvent> {
        self.subscribers
            .get_mut(subscriber_id)
            .and_then(|sub| sub.queue.pop_front())
    }

    /// Returns the deterministic sorted list of subscriber IDs that would receive an event
    /// on `topic` (matching subscriptions and passing ACL checks).
    pub fn matching_subscribers(&self, topic: &str, workspace_id: Option<&str>) -> Vec<String> {
        if !is_valid_topic(topic) {
            return Vec::new();
        }
        self.subscribers
            .iter()
            .filter_map(|(id, sub)| {
                if sub.matches_any_subscription(topic) && sub.scope.allows(topic, workspace_id) {
                    Some(id.clone())
                } else {
                    None
                }
            })
            .collect()
    }

    /// Returns stats for a single subscriber.
    pub fn subscriber_stats(&self, subscriber_id: &str) -> Option<SubscriberStats> {
        self.subscribers.get(subscriber_id).map(|sub| SubscriberStats {
            subscriber_id: subscriber_id.to_string(),
            subscription_count: sub.subscriptions.len(),
            queued_len: sub.queue.len(),
            max_queue_len: sub.max_queue_len,
            delivered_count: sub.delivered_count,
            coalesced_count: sub.coalesced_count,
            dropped_count: sub.dropped_count,
        })
    }

    /// Returns stats for all registered subscribers in deterministic ID order.
    pub fn all_subscriber_stats(&self) -> Vec<SubscriberStats> {
        self.subscribers
            .iter()
            .map(|(id, sub)| SubscriberStats {
                subscriber_id: id.clone(),
                subscription_count: sub.subscriptions.len(),
                queued_len: sub.queue.len(),
                max_queue_len: sub.max_queue_len,
                delivered_count: sub.delivered_count,
                coalesced_count: sub.coalesced_count,
                dropped_count: sub.dropped_count,
            })
            .collect()
    }

    /// Returns the number of registered subscribers.
    pub fn subscriber_count(&self) -> usize {
        self.subscribers.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_exact_single_segment_and_prefix_wildcards() {
        // Exact
        assert!(topic_matches("workspace:w1", "workspace:w1"));
        assert!(!topic_matches("workspace:w1", "workspace:w2"));
        assert!(!topic_matches("workspace:w1", "workspace:w1:events"));

        // Single-segment wildcard
        assert!(topic_matches("thread:*:events", "thread:t1:events"));
        assert!(topic_matches("thread:*:events", "thread:abc-99:events"));
        assert!(!topic_matches("thread:*:events", "thread:t1:logs"));
        assert!(!topic_matches("thread:*:events", "thread:events"));
        assert!(!topic_matches("thread:*:events", "thread:t1:sub:events"));

        // Prefix wildcard
        assert!(topic_matches("workspace:*", "workspace:w1"));
        assert!(topic_matches("workspace:*", "workspace:w1:git:status"));
        assert!(!topic_matches("workspace:*", "workspace"));
        assert!(!topic_matches("workspace:*", "thread:t1:events"));

        // Root wildcard & invalid inputs
        assert!(topic_matches("*", "system:health"));
        assert!(!topic_matches("", "workspace:w1"));
        assert!(!topic_matches("workspace:*", ""));
        assert!(!topic_matches("workspace::w1", "workspace:w1"));
        assert!(!topic_matches("workspace:w*", "workspace:w1"));
    }

    #[test]
    fn enforces_acl_scope_silently_without_leaking_or_dropping() {
        let mut router = TopicRouter::new(16, 16);

        router.register_subscriber("admin", SubscriberScope::allow_all(), None);
        router.register_subscriber(
            "ws1-only",
            SubscriberScope::with_workspaces(["w1"]),
            None,
        );
        router.register_subscriber(
            "threads-only",
            SubscriberScope::with_topic_prefixes(["thread:*:events"]),
            None,
        );

        for sub in ["admin", "ws1-only", "threads-only"] {
            router.subscribe(sub, "workspace:*").unwrap();
            router.subscribe(sub, "thread:*:events").unwrap();
        }

        // Workspace w2 event: admin gets it, ws1-only & threads-only are silently filtered.
        let r1 = router.publish("workspace:w2:git", r#"{"dirty":true}"#, None, 1_000);
        assert_eq!(r1.delivered, 1);
        assert_eq!(r1.filtered_by_acl, 2);
        assert_eq!(r1.dropped, 0);

        // Thread event scoped to w1: all 3 get it!
        let r2 = router.publish(
            "thread:t42:events",
            r#"{"delta":"hi"}"#,
            Some("w1".to_string()),
            1_010,
        );
        assert_eq!(r2.delivered, 3);
        assert_eq!(r2.filtered_by_acl, 0);

        // Thread event scoped to w2: admin and threads-only get it; ws1-only is silently filtered.
        let r3 = router.publish(
            "thread:t43:events",
            r#"{"delta":"secret"}"#,
            Some("w2".to_string()),
            1_020,
        );
        assert_eq!(r3.delivered, 2);
        assert_eq!(r3.filtered_by_acl, 1);

        let ws1_events = router.drain_subscriber("ws1-only");
        assert_eq!(ws1_events.len(), 1);
        assert_eq!(ws1_events[0].topic, "thread:t42:events");
        assert_eq!(
            router.subscriber_stats("ws1-only").unwrap().dropped_count,
            0
        );
    }

    #[test]
    fn enforces_bounded_queue_with_drop_oldest_backpressure() {
        let mut router = TopicRouter::new(3, 8);
        router.register_subscriber("mobile-1", SubscriberScope::allow_all(), Some(2));
        router.subscribe("mobile-1", "workspace:*").unwrap();

        router.publish("workspace:w1:log", "m1", None, 100);
        router.publish("workspace:w1:log", "m2", None, 200);
        let r3 = router.publish("workspace:w1:log", "m3", None, 300);
        let r4 = router.publish("workspace:w1:log", "m4", None, 400);

        assert_eq!(r3.dropped, 1);
        assert_eq!(r4.dropped, 1);

        let stats = router.subscriber_stats("mobile-1").unwrap();
        assert_eq!(stats.queued_len, 2);
        assert_eq!(stats.dropped_count, 2);
        assert_eq!(stats.delivered_count, 4);

        let drained = router.drain_subscriber("mobile-1");
        let payloads: Vec<&str> = drained.iter().map(|e| e.payload.as_str()).collect();
        assert_eq!(payloads, vec!["m3", "m4"]);
    }

    #[test]
    fn coalesces_high_frequency_snapshots_in_place() {
        let mut router = TopicRouter::new(2, 8);
        router.register_subscriber("sub-a", SubscriberScope::allow_all(), Some(2));
        router.subscribe("sub-a", "workspace:*").unwrap();

        // Fill queue with 1 regular event + 1 coalesced snapshot
        router.publish("workspace:w1:alert", "important", None, 100);
        let c1 = router.publish_coalesced("workspace:w1:screen", "pty-1", "frame-1", None, 200);
        assert_eq!(c1.delivered, 1);
        assert_eq!(c1.coalesced, 0);
        assert_eq!(c1.dropped, 0);

        // Subsequent snapshots with same coalescing key replace frame-1 in place — zero drops!
        let c2 = router.publish_coalesced("workspace:w1:screen", "pty-1", "frame-2", None, 210);
        let c3 = router.publish_coalesced("workspace:w1:screen", "pty-1", "frame-3", None, 220);
        assert_eq!(c2.coalesced, 1);
        assert_eq!(c2.dropped, 0);
        assert_eq!(c3.coalesced, 1);
        assert_eq!(c3.dropped, 0);

        let stats = router.subscriber_stats("sub-a").unwrap();
        assert_eq!(stats.queued_len, 2);
        assert_eq!(stats.dropped_count, 0);
        assert_eq!(stats.coalesced_count, 2);

        let events = router.drain_subscriber("sub-a");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].payload, "important");
        assert_eq!(events[1].payload, "frame-3");
        assert_eq!(events[1].published_at_ms, 220);
    }

    #[test]
    fn enforces_subscription_limits_and_deterministic_fanout_order() {
        let mut router = TopicRouter::new(8, 2);
        router.register_subscriber("sub-z", SubscriberScope::allow_all(), None);
        router.register_subscriber("sub-a", SubscriberScope::allow_all(), None);

        assert_eq!(router.subscribe("sub-a", "workspace:w1"), Ok(true));
        assert_eq!(router.subscribe("sub-a", "workspace:w1"), Ok(false)); // idempotent
        assert_eq!(router.subscribe("sub-a", "thread:*:events"), Ok(true));
        assert_eq!(
            router.subscribe("sub-a", "system:*"),
            Err("subscription_limit_exceeded")
        );
        assert_eq!(router.subscribe("sub-z", "workspace:*"), Ok(true));

        let matched = router.matching_subscribers("workspace:w1", None);
        assert_eq!(matched, vec!["sub-a".to_string(), "sub-z".to_string()]);

        assert!(router.unsubscribe("sub-a", "workspace:w1"));
        assert_eq!(
            router.matching_subscribers("workspace:w1", None),
            vec!["sub-z".to_string()]
        );
        assert!(router.unregister_subscriber("sub-z"));
        assert_eq!(router.subscriber_count(), 1);
    }
}
