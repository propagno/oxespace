//! Deterministic dual-bounded (entry count + byte weight) LRU cache (`oxed-index`).
//!
//! Supports per-entry TTL expiration driven by an explicit `now_ms` clock,
//! prefix invalidation, pin/unpin eviction protection, and hit-rate/eviction telemetry.

use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};

/// Capacity and default TTL configuration for [`WeightedLruCache`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheConfig {
    /// Maximum number of entries allowed in the cache.
    pub max_entries: usize,
    /// Maximum cumulative byte weight allowed across all cached entries.
    pub max_bytes: usize,
    /// Optional default TTL in milliseconds applied when an insert specifies `None`.
    pub default_ttl_ms: Option<u64>,
}

impl Default for CacheConfig {
    fn default() -> Self {
        Self {
            max_entries: 1024,
            max_bytes: 16 * 1024 * 1024,
            default_ttl_ms: None,
        }
    }
}

/// Telemetry snapshot for [`WeightedLruCache`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    /// Current number of stored entries.
    pub entries: usize,
    /// Current number of pinned entries protected from LRU eviction.
    pub pinned_entries: usize,
    /// Current cumulative byte weight of stored entries.
    pub current_bytes: usize,
    /// Configured maximum entry count.
    pub max_entries: usize,
    /// Configured maximum byte weight.
    pub max_bytes: usize,
    /// Total cache hits recorded by `get` / `get_mut`.
    pub hits: u64,
    /// Total cache misses recorded by `get` / `get_mut` (including expired lookups).
    pub misses: u64,
    /// Ratio of `hits / (hits + misses)`, or `0.0` if no lookups have occurred.
    pub hit_rate: f64,
    /// Total entries evicted due to entry-count or byte-weight pressure.
    pub evictions: u64,
    /// Total byte weight reclaimed via LRU eviction.
    pub evicted_bytes: u64,
    /// Total entries removed due to TTL expiration.
    pub expirations: u64,
    /// Total entries removed via `invalidate_prefix`.
    pub invalidations: u64,
}

#[derive(Debug, Clone)]
struct CacheEntry<V> {
    value: V,
    weight_bytes: usize,
    expires_at_ms: Option<u64>,
    last_access_seq: u64,
    pinned: bool,
}

impl<V> CacheEntry<V> {
    fn is_expired(&self, now_ms: u64) -> bool {
        self.expires_at_ms
            .map(|deadline| now_ms >= deadline)
            .unwrap_or(false)
    }
}

/// Deterministic dual-bounded LRU cache keyed by `String`.
#[derive(Debug, Clone)]
pub struct WeightedLruCache<V> {
    config: CacheConfig,
    entries: HashMap<String, CacheEntry<V>>,
    lru_order: BTreeMap<u64, String>,
    next_seq: u64,
    current_bytes: usize,
    pinned_count: usize,
    pinned_bytes: usize,
    hits: u64,
    misses: u64,
    evictions: u64,
    evicted_bytes: u64,
    expirations: u64,
    invalidations: u64,
}

impl<V> WeightedLruCache<V> {
    /// Creates a new [`WeightedLruCache`] with the given [`CacheConfig`].
    pub fn new(config: CacheConfig) -> Self {
        Self {
            config,
            entries: HashMap::new(),
            lru_order: BTreeMap::new(),
            next_seq: 1,
            current_bytes: 0,
            pinned_count: 0,
            pinned_bytes: 0,
            hits: 0,
            misses: 0,
            evictions: 0,
            evicted_bytes: 0,
            expirations: 0,
            invalidations: 0,
        }
    }

    /// Returns a reference to the cache configuration.
    pub fn config(&self) -> &CacheConfig {
        &self.config
    }

    /// Inserts or replaces an entry with an explicit byte weight and optional TTL override.
    ///
    /// Returns `true` if the entry was admitted, or `false` if the entry cannot fit within
    /// configured bounds (e.g., `weight_bytes > max_bytes`, `max_entries == 0`, or pinned
    /// entries occupy all available capacity).
    pub fn insert(
        &mut self,
        key: impl Into<String>,
        value: V,
        weight_bytes: usize,
        ttl_ms: Option<u64>,
        now_ms: u64,
    ) -> bool {
        let key = key.into();

        // Purge expired entries first so they never block admission or trigger unnecessary evictions.
        self.purge_expired(now_ms);

        // If the key already exists, preserve its pinned flag across updates and temporarily
        // remove it so capacity checks reflect the new weight accurately.
        let was_pinned = self
            .remove_entry_internal(&key)
            .map(|old| old.pinned)
            .unwrap_or(false);

        if self.config.max_entries == 0 || weight_bytes > self.config.max_bytes {
            return false;
        }

        // Check if pinned entries leave enough headroom for the incoming entry.
        if self.pinned_count + 1 > self.config.max_entries
            || self.pinned_bytes.saturating_add(weight_bytes) > self.config.max_bytes
        {
            return false;
        }

        // Evict least-recently-used unpinned entries until the incoming entry fits.
        self.evict_for_admission(1, weight_bytes);

        if self.entries.len() + 1 > self.config.max_entries
            || self.current_bytes.saturating_add(weight_bytes) > self.config.max_bytes
        {
            return false;
        }

        let effective_ttl = ttl_ms.or(self.config.default_ttl_ms);
        let expires_at_ms = effective_ttl.map(|ttl| now_ms.saturating_add(ttl));
        let seq = self.alloc_seq();

        self.lru_order.insert(seq, key.clone());
        self.current_bytes = self.current_bytes.saturating_add(weight_bytes);
        if was_pinned {
            self.pinned_count += 1;
            self.pinned_bytes = self.pinned_bytes.saturating_add(weight_bytes);
        }

        self.entries.insert(
            key,
            CacheEntry {
                value,
                weight_bytes,
                expires_at_ms,
                last_access_seq: seq,
                pinned: was_pinned,
            },
        );
        true
    }

    /// Retrieves a shared reference to the value for `key` if present and not expired at `now_ms`.
    /// Updates LRU recency and hit/miss telemetry.
    pub fn get(&mut self, key: &str, now_ms: u64) -> Option<&V> {
        let is_expired = match self.entries.get(key) {
            Some(entry) => entry.is_expired(now_ms),
            None => {
                self.misses += 1;
                return None;
            }
        };

        if is_expired {
            self.remove_entry_internal(key);
            self.expirations += 1;
            self.misses += 1;
            return None;
        }

        let seq = self.alloc_seq();
        if let Some(entry) = self.entries.get_mut(key) {
            self.lru_order.remove(&entry.last_access_seq);
            entry.last_access_seq = seq;
            self.lru_order.insert(seq, key.to_string());
            self.hits += 1;
            return Some(&entry.value);
        }

        self.misses += 1;
        None
    }

    /// Retrieves a mutable reference to the value for `key` if present and not expired at `now_ms`.
    /// Updates LRU recency and hit/miss telemetry.
    pub fn get_mut(&mut self, key: &str, now_ms: u64) -> Option<&mut V> {
        let is_expired = match self.entries.get(key) {
            Some(entry) => entry.is_expired(now_ms),
            None => {
                self.misses += 1;
                return None;
            }
        };

        if is_expired {
            self.remove_entry_internal(key);
            self.expirations += 1;
            self.misses += 1;
            return None;
        }

        let seq = self.alloc_seq();
        if let Some(entry) = self.entries.get_mut(key) {
            self.lru_order.remove(&entry.last_access_seq);
            entry.last_access_seq = seq;
            self.lru_order.insert(seq, key.to_string());
            self.hits += 1;
            return Some(&mut entry.value);
        }

        self.misses += 1;
        None
    }

    /// Non-mutating lookup that checks TTL at `now_ms` without updating LRU recency or telemetry.
    pub fn peek(&self, key: &str, now_ms: u64) -> Option<&V> {
        self.entries
            .get(key)
            .filter(|entry| !entry.is_expired(now_ms))
            .map(|entry| &entry.value)
    }

    /// Returns `true` if `key` is present and not expired at `now_ms`.
    pub fn contains_key(&self, key: &str, now_ms: u64) -> bool {
        self.peek(key, now_ms).is_some()
    }

    /// Removes a specific key from the cache, returning its value if present.
    pub fn remove(&mut self, key: &str) -> Option<V> {
        self.remove_entry_internal(key).map(|entry| entry.value)
    }

    /// Removes all entries whose keys start with `prefix` (including pinned entries).
    /// Returns the number of invalidated entries.
    pub fn invalidate_prefix(&mut self, prefix: &str) -> usize {
        let keys_to_remove: Vec<String> = self
            .entries
            .keys()
            .filter(|k| k.starts_with(prefix))
            .cloned()
            .collect();

        let count = keys_to_remove.len();
        for key in keys_to_remove {
            self.remove_entry_internal(&key);
        }
        self.invalidations += count as u64;
        count
    }

    /// Proactively removes all entries whose TTL has expired at `now_ms`.
    /// Returns the number of expired entries removed.
    pub fn purge_expired(&mut self, now_ms: u64) -> usize {
        let expired_keys: Vec<String> = self
            .entries
            .iter()
            .filter(|(_, entry)| entry.is_expired(now_ms))
            .map(|(k, _)| k.clone())
            .collect();

        let count = expired_keys.len();
        for key in expired_keys {
            self.remove_entry_internal(&key);
        }
        self.expirations += count as u64;
        count
    }

    /// Pins `key` so it will not be evicted by entry-count or byte-weight pressure.
    /// Returns `true` if `key` exists in the cache.
    pub fn pin(&mut self, key: &str) -> bool {
        let Some(entry) = self.entries.get_mut(key) else {
            return false;
        };
        if !entry.pinned {
            entry.pinned = true;
            self.pinned_count += 1;
            self.pinned_bytes = self.pinned_bytes.saturating_add(entry.weight_bytes);
        }
        true
    }

    /// Unpins `key`, allowing it to be evicted normally under LRU capacity pressure.
    /// Returns `true` if `key` exists in the cache.
    pub fn unpin(&mut self, key: &str) -> bool {
        let Some(entry) = self.entries.get_mut(key) else {
            return false;
        };
        if entry.pinned {
            entry.pinned = false;
            self.pinned_count = self.pinned_count.saturating_sub(1);
            self.pinned_bytes = self.pinned_bytes.saturating_sub(entry.weight_bytes);
        }
        true
    }

    /// Returns `true` if `key` exists and is currently pinned.
    pub fn is_pinned(&self, key: &str) -> bool {
        self.entries.get(key).map(|e| e.pinned).unwrap_or(false)
    }

    /// Clears all entries and resets current byte/pin counters (preserves cumulative telemetry).
    pub fn clear(&mut self) {
        self.entries.clear();
        self.lru_order.clear();
        self.current_bytes = 0;
        self.pinned_count = 0;
        self.pinned_bytes = 0;
    }

    /// Returns the number of entries currently stored (including any not yet purged expired ones).
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns `true` if the cache contains no entries.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Returns the current cumulative byte weight of stored entries.
    pub fn current_bytes(&self) -> usize {
        self.current_bytes
    }

    /// Returns a telemetry snapshot of the cache.
    pub fn stats(&self) -> CacheStats {
        let total_lookups = self.hits + self.misses;
        let hit_rate = if total_lookups == 0 {
            0.0
        } else {
            self.hits as f64 / total_lookups as f64
        };
        CacheStats {
            entries: self.entries.len(),
            pinned_entries: self.pinned_count,
            current_bytes: self.current_bytes,
            max_entries: self.config.max_entries,
            max_bytes: self.config.max_bytes,
            hits: self.hits,
            misses: self.misses,
            hit_rate,
            evictions: self.evictions,
            evicted_bytes: self.evicted_bytes,
            expirations: self.expirations,
            invalidations: self.invalidations,
        }
    }

    fn alloc_seq(&mut self) -> u64 {
        let seq = self.next_seq;
        self.next_seq = self.next_seq.wrapping_add(1);
        seq
    }

    fn remove_entry_internal(&mut self, key: &str) -> Option<CacheEntry<V>> {
        let entry = self.entries.remove(key)?;
        self.lru_order.remove(&entry.last_access_seq);
        self.current_bytes = self.current_bytes.saturating_sub(entry.weight_bytes);
        if entry.pinned {
            self.pinned_count = self.pinned_count.saturating_sub(1);
            self.pinned_bytes = self.pinned_bytes.saturating_sub(entry.weight_bytes);
        }
        Some(entry)
    }

    fn evict_for_admission(&mut self, incoming_entries: usize, incoming_bytes: usize) {
        while self.entries.len() + incoming_entries > self.config.max_entries
            || self.current_bytes.saturating_add(incoming_bytes) > self.config.max_bytes
        {
            let victim_key = self
                .lru_order
                .values()
                .find(|k| {
                    self.entries
                        .get(k.as_str())
                        .map(|e| !e.pinned)
                        .unwrap_or(false)
                })
                .cloned();

            let Some(key) = victim_key else {
                break;
            };

            if let Some(removed) = self.remove_entry_internal(&key) {
                self.evictions += 1;
                self.evicted_bytes += removed.weight_bytes as u64;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_entry_count_and_byte_weight_lru_eviction() {
        let mut cache = WeightedLruCache::new(CacheConfig {
            max_entries: 3,
            max_bytes: 100,
            default_ttl_ms: None,
        });

        assert!(cache.insert("a", "alpha", 30, None, 10));
        assert!(cache.insert("b", "beta", 30, None, 20));
        assert!(cache.insert("c", "gamma", 30, None, 30));
        assert_eq!(cache.len(), 3);
        assert_eq!(cache.current_bytes(), 90);

        // Touch `a` so `b` becomes least recently used.
        assert_eq!(cache.get("a", 35), Some(&"alpha"));

        // Inserting `d` triggers count eviction of `b`.
        assert!(cache.insert("d", "delta", 30, None, 40));
        assert_eq!(cache.len(), 3);
        assert!(!cache.contains_key("b", 40));
        assert!(cache.contains_key("a", 40));
        assert!(cache.contains_key("c", 40));
        assert!(cache.contains_key("d", 40));

        // Inserting `e` with weight 70 forces byte-weight eviction of `c` and `a` (leaving `d` + `e` = 100 bytes).
        assert!(cache.insert("e", "epsilon", 70, None, 50));
        assert_eq!(cache.len(), 2);
        assert_eq!(cache.current_bytes(), 100);
        assert!(!cache.contains_key("c", 50));
        assert!(!cache.contains_key("a", 50));
        assert!(cache.contains_key("d", 50));
        assert!(cache.contains_key("e", 50));

        // Oversized entry (> max_bytes) is rejected.
        assert!(!cache.insert("huge", "nope", 101, None, 60));

        let stats = cache.stats();
        assert_eq!(stats.evictions, 3);
        assert_eq!(stats.evicted_bytes, 90);
        assert_eq!(stats.hits, 1);
        assert_eq!(stats.misses, 0);
        assert!((stats.hit_rate - 1.0).abs() < f64::EPSILON);
    }

    #[test]
    fn expires_entries_by_per_entry_and_default_ttl() {
        let mut cache = WeightedLruCache::new(CacheConfig {
            max_entries: 8,
            max_bytes: 1024,
            default_ttl_ms: Some(100),
        });

        // Uses default TTL (100ms -> expires at 1100)
        assert!(cache.insert("default_ttl", 1, 16, None, 1000));
        // Custom shorter TTL (50ms -> expires at 1050)
        assert!(cache.insert("short_ttl", 2, 16, Some(50), 1000));
        // Custom longer TTL (500ms -> expires at 1500)
        assert!(cache.insert("long_ttl", 3, 16, Some(500), 1000));

        assert_eq!(cache.get("short_ttl", 1049), Some(&2));
        // At 1050, `short_ttl` is expired
        assert_eq!(cache.get("short_ttl", 1050), None);
        assert_eq!(cache.get("default_ttl", 1050), Some(&1));

        // At 1100, `default_ttl` expires via purge_expired
        let purged = cache.purge_expired(1100);
        assert_eq!(purged, 1);
        assert_eq!(cache.len(), 1);
        assert_eq!(cache.get("long_ttl", 1499), Some(&3));
        assert_eq!(cache.get("long_ttl", 1500), None);

        let stats = cache.stats();
        assert_eq!(stats.expirations, 3);
        assert_eq!(stats.hits, 3);
        assert_eq!(stats.misses, 2);
        assert!((stats.hit_rate - 0.6).abs() < 1e-9);
    }

    #[test]
    fn supports_pin_unpin_and_prefix_invalidation() {
        let mut cache = WeightedLruCache::new(CacheConfig {
            max_entries: 2,
            max_bytes: 100,
            default_ttl_ms: None,
        });

        assert!(cache.insert("ws:a:file1", 10, 40, None, 1));
        assert!(cache.insert("ws:a:file2", 20, 40, None, 2));
        assert!(cache.pin("ws:a:file1"));
        assert!(cache.is_pinned("ws:a:file1"));
        assert!(!cache.pin("missing"));

        // `ws:a:file1` is oldest, but pinned — so `ws:a:file2` is evicted instead!
        assert!(cache.insert("ws:b:file1", 30, 40, None, 3));
        assert!(cache.contains_key("ws:a:file1", 3));
        assert!(!cache.contains_key("ws:a:file2", 3));
        assert!(cache.contains_key("ws:b:file1", 3));

        // Pin `ws:b:file1` too — now cache is full of pinned entries and rejects new inserts.
        assert!(cache.pin("ws:b:file1"));
        assert!(!cache.insert("ws:c:file1", 40, 20, None, 4));

        // Unpinning `ws:a:file1` allows eviction again.
        assert!(cache.unpin("ws:a:file1"));
        assert!(!cache.is_pinned("ws:a:file1"));
        assert!(cache.insert("ws:b:file2", 50, 40, None, 5));
        assert!(!cache.contains_key("ws:a:file1", 5));
        assert!(cache.contains_key("ws:b:file1", 5));
        assert!(cache.contains_key("ws:b:file2", 5));

        // Prefix invalidation removes all matching keys including pinned ones.
        let invalidated = cache.invalidate_prefix("ws:b:");
        assert_eq!(invalidated, 2);
        assert!(cache.is_empty());
        assert_eq!(cache.current_bytes(), 0);

        let stats = cache.stats();
        assert_eq!(stats.invalidations, 2);
        assert_eq!(stats.pinned_entries, 0);
    }
}
