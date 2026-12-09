//! Incremental state-vector & delta sync engine (`oxed-remote`).
//!
//! Designed for mobile and remote clients reconnecting over constrained or
//! intermittent links:
//! - Tracks a monotonic revision `seq: u64` over a key-value state map.
//! - Maintains a bounded mutation log (`max_log_entries`) with eviction tracking.
//! - Coalesces redundant updates per key within a delta window (latest-write-wins)
//!   while preserving deterministic causal ordering.
//! - Automatically falls back to [`SyncPacket::FullSnapshot`] when
//!   `client_last_seq` has been evicted, is ahead of the server, or when the
//!   coalesced delta exceeds `snapshot_threshold_ratio` of full state size.
//! - Tracks per-client acknowledged revisions (state vector) and supports
//!   compaction through the minimum acknowledged revision.

use std::collections::{BTreeMap, VecDeque};

/// Default maximum number of raw mutations retained in the bounded log.
pub const DEFAULT_MAX_LOG_ENTRIES: usize = 1024;

/// Default ratio of coalesced delta size to full state size above which
/// [`SyncPacket::FullSnapshot`] is preferred over [`SyncPacket::Delta`].
pub const DEFAULT_SNAPSHOT_THRESHOLD_RATIO: f64 = 0.75;

/// Configuration for [`DeltaSyncEngine`].
#[derive(Debug, Clone, PartialEq)]
pub struct DeltaSyncConfig {
    /// Maximum number of raw mutations retained in the bounded mutation log.
    pub max_log_entries: usize,
    /// When `coalesced_delta.len() > state.len() * snapshot_threshold_ratio`,
    /// the engine falls back to [`SyncPacket::FullSnapshot`].
    pub snapshot_threshold_ratio: f64,
}

impl Default for DeltaSyncConfig {
    fn default() -> Self {
        Self {
            max_log_entries: DEFAULT_MAX_LOG_ENTRIES,
            snapshot_threshold_ratio: DEFAULT_SNAPSHOT_THRESHOLD_RATIO,
        }
    }
}

/// A single key-value mutation recorded at a monotonic revision `seq`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncMutation {
    /// Insert or overwrite `key` with `value` at revision `seq`.
    Upsert {
        seq: u64,
        key: String,
        value: Vec<u8>,
    },
    /// Delete `key` at revision `seq`.
    Delete { seq: u64, key: String },
}

impl SyncMutation {
    /// Returns the monotonic revision sequence number of this mutation.
    pub fn seq(&self) -> u64 {
        match self {
            Self::Upsert { seq, .. } | Self::Delete { seq, .. } => *seq,
        }
    }

    /// Returns the key affected by this mutation.
    pub fn key(&self) -> &str {
        match self {
            Self::Upsert { key, .. } | Self::Delete { key, .. } => key.as_str(),
        }
    }

    /// Returns `true` if this mutation is a deletion tombstone.
    pub fn is_delete(&self) -> bool {
        matches!(self, Self::Delete { .. })
    }
}

/// Reason a sync computation emitted [`SyncPacket::FullSnapshot`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnapshotReason {
    /// The client's `client_last_seq` is older than the retained mutation log.
    HistoryEvicted,
    /// The client's `client_last_seq` is greater than the server's `current_seq`.
    ClientAheadOfServer,
    /// The coalesced delta exceeded `snapshot_threshold_ratio` of full state size.
    ThresholdExceeded,
}

/// Sync payload emitted by [`DeltaSyncEngine::compute_sync`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncPacket {
    /// Incremental, coalesced mutations covering `(from_seq, to_seq]`.
    Delta {
        from_seq: u64,
        to_seq: u64,
        mutations: Vec<SyncMutation>,
    },
    /// Complete materialized state snapshot at revision `seq`.
    FullSnapshot {
        seq: u64,
        state: BTreeMap<String, Vec<u8>>,
        reason: SnapshotReason,
    },
}

/// Error returned when applying a [`SyncPacket`] to a local replica state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncApplyError {
    /// A [`SyncPacket::Delta`] had a `from_seq` that did not match the replica's `local_seq`.
    SequenceMismatch { expected: u64, got: u64 },
}

/// Operational statistics reported by [`DeltaSyncEngine::stats`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SyncStats {
    /// Current monotonic revision sequence number.
    pub current_seq: u64,
    /// Number of live keys in the materialized state.
    pub state_keys: usize,
    /// Number of raw mutation entries currently retained in the bounded log.
    pub log_len: usize,
    /// Highest revision sequence number evicted from the log (`0` if none).
    pub evicted_through_seq: u64,
    /// Total mutations applied to the engine.
    pub total_mutations: u64,
    /// Total raw log entries evicted due to capacity or compaction.
    pub total_evicted: u64,
    /// Total [`SyncPacket::Delta`] packets served.
    pub deltas_served: u64,
    /// Total [`SyncPacket::FullSnapshot`] packets served.
    pub snapshots_served: u64,
    /// Total redundant mutations eliminated by coalescing across served deltas.
    pub coalesced_mutations: u64,
}

/// Incremental state-vector & delta sync engine.
#[derive(Debug, Clone)]
pub struct DeltaSyncEngine {
    config: DeltaSyncConfig,
    current_seq: u64,
    evicted_through_seq: u64,
    state: BTreeMap<String, Vec<u8>>,
    mutation_log: VecDeque<SyncMutation>,
    client_vector: BTreeMap<String, u64>,
    total_mutations: u64,
    total_evicted: u64,
    deltas_served: u64,
    snapshots_served: u64,
    coalesced_mutations: u64,
}

impl Default for DeltaSyncEngine {
    fn default() -> Self {
        Self::new(DeltaSyncConfig::default())
    }
}

impl DeltaSyncEngine {
    /// Creates a new empty [`DeltaSyncEngine`] with the given configuration.
    pub fn new(config: DeltaSyncConfig) -> Self {
        Self {
            config,
            current_seq: 0,
            evicted_through_seq: 0,
            state: BTreeMap::new(),
            mutation_log: VecDeque::new(),
            client_vector: BTreeMap::new(),
            total_mutations: 0,
            total_evicted: 0,
            deltas_served: 0,
            snapshots_served: 0,
            coalesced_mutations: 0,
        }
    }

    /// Returns the active configuration.
    pub fn config(&self) -> &DeltaSyncConfig {
        &self.config
    }

    /// Returns the current monotonic revision sequence number.
    pub fn current_seq(&self) -> u64 {
        self.current_seq
    }

    /// Returns the highest revision sequence number evicted from the bounded log.
    pub fn evicted_through_seq(&self) -> u64 {
        self.evicted_through_seq
    }

    /// Looks up the current value for `key`.
    pub fn get(&self, key: &str) -> Option<&[u8]> {
        self.state.get(key).map(Vec::as_slice)
    }

    /// Returns the number of live keys in the materialized state.
    pub fn len(&self) -> usize {
        self.state.len()
    }

    /// Returns `true` if the materialized state has no live keys.
    pub fn is_empty(&self) -> bool {
        self.state.is_empty()
    }

    /// Returns a read-only view of the materialized state.
    pub fn state(&self) -> &BTreeMap<String, Vec<u8>> {
        &self.state
    }

    /// Returns the current per-client acknowledged revision state vector.
    pub fn state_vector(&self) -> &BTreeMap<String, u64> {
        &self.client_vector
    }

    /// Records an acknowledged revision for `client_id` (monotonic per client).
    pub fn ack_client(&mut self, client_id: impl Into<String>, acked_seq: u64) {
        let clamped = acked_seq.min(self.current_seq);
        let entry = self.client_vector.entry(client_id.into()).or_insert(0);
        if clamped > *entry {
            *entry = clamped;
        }
    }

    /// Returns the last acknowledged revision for `client_id`, if tracked.
    pub fn client_seq(&self, client_id: &str) -> Option<u64> {
        self.client_vector.get(client_id).copied()
    }

    /// Removes `client_id` from the state vector. Returns `true` if it was present.
    pub fn remove_client(&mut self, client_id: &str) -> bool {
        self.client_vector.remove(client_id).is_some()
    }

    /// Returns the minimum acknowledged revision across all tracked clients.
    pub fn min_client_seq(&self) -> Option<u64> {
        self.client_vector.values().copied().min()
    }

    /// Compacts log entries already acknowledged by every tracked client.
    ///
    /// Does nothing if no clients are tracked. Returns the number of evicted log entries.
    pub fn compact_through_acked(&mut self) -> usize {
        let Some(min_acked) = self.min_client_seq() else {
            return 0;
        };
        let mut removed = 0usize;
        while let Some(front) = self.mutation_log.front() {
            if front.seq() <= min_acked {
                let evicted = self.mutation_log.pop_front().expect("checked front");
                self.evicted_through_seq = self.evicted_through_seq.max(evicted.seq());
                self.total_evicted += 1;
                removed += 1;
            } else {
                break;
            }
        }
        removed
    }

    /// Inserts or updates `key` with `value`, advancing `seq` by 1 and returning the new revision.
    pub fn upsert(&mut self, key: impl Into<String>, value: Vec<u8>) -> u64 {
        let key = key.into();
        self.current_seq += 1;
        let seq = self.current_seq;
        self.state.insert(key.clone(), value.clone());
        self.push_mutation(SyncMutation::Upsert { seq, key, value });
        seq
    }

    /// Inserts or updates `key` only if its value differs from the current stored bytes.
    ///
    /// Returns `Some(seq)` if a mutation was recorded, or `None` if unchanged.
    pub fn upsert_if_changed(&mut self, key: impl Into<String>, value: Vec<u8>) -> Option<u64> {
        let key = key.into();
        if self.state.get(&key).map(Vec::as_slice) == Some(value.as_slice()) {
            return None;
        }
        Some(self.upsert(key, value))
    }

    /// Deletes `key` if present, advancing `seq` by 1 and returning `Some(seq)`.
    ///
    /// Returns `None` without advancing `seq` if `key` does not exist.
    pub fn delete(&mut self, key: &str) -> Option<u64> {
        self.state.remove(key)?;
        self.current_seq += 1;
        let seq = self.current_seq;
        self.push_mutation(SyncMutation::Delete {
            seq,
            key: key.to_string(),
        });
        Some(seq)
    }

    /// Computes a [`SyncPacket`] for a tracked client using its last acknowledged revision
    /// (defaulting to `0` if unknown).
    pub fn compute_sync_for_client(&mut self, client_id: &str) -> SyncPacket {
        let last_seq = self.client_seq(client_id).unwrap_or(0);
        self.compute_sync(last_seq)
    }

    /// Computes the minimal [`SyncPacket`] needed to bring a client from `client_last_seq`
    /// to `current_seq`.
    ///
    /// Fallback rules:
    /// - `client_last_seq == current_seq` -> empty [`SyncPacket::Delta`].
    /// - `client_last_seq > current_seq` -> [`SyncPacket::FullSnapshot`] (`ClientAheadOfServer`).
    /// - `client_last_seq < evicted_through_seq` -> [`SyncPacket::FullSnapshot`] (`HistoryEvicted`).
    /// - Coalesced delta size `> state.len() * snapshot_threshold_ratio` ->
    ///   [`SyncPacket::FullSnapshot`] (`ThresholdExceeded`).
    pub fn compute_sync(&mut self, client_last_seq: u64) -> SyncPacket {
        if client_last_seq == self.current_seq {
            self.deltas_served += 1;
            return SyncPacket::Delta {
                from_seq: client_last_seq,
                to_seq: self.current_seq,
                mutations: Vec::new(),
            };
        }

        if client_last_seq > self.current_seq {
            self.snapshots_served += 1;
            return SyncPacket::FullSnapshot {
                seq: self.current_seq,
                state: self.state.clone(),
                reason: SnapshotReason::ClientAheadOfServer,
            };
        }

        if client_last_seq < self.evicted_through_seq {
            self.snapshots_served += 1;
            return SyncPacket::FullSnapshot {
                seq: self.current_seq,
                state: self.state.clone(),
                reason: SnapshotReason::HistoryEvicted,
            };
        }

        // Coalesce mutations in (client_last_seq, current_seq] using latest-write-wins per key.
        let mut raw_count = 0usize;
        let mut latest_by_key: BTreeMap<&str, &SyncMutation> = BTreeMap::new();
        for mutation in &self.mutation_log {
            if mutation.seq() > client_last_seq {
                raw_count += 1;
                latest_by_key.insert(mutation.key(), mutation);
            }
        }

        let mut coalesced: Vec<SyncMutation> =
            latest_by_key.into_values().cloned().collect();
        coalesced.sort_by_key(SyncMutation::seq);

        let ratio = if self.config.snapshot_threshold_ratio.is_nan() {
            DEFAULT_SNAPSHOT_THRESHOLD_RATIO
        } else {
            self.config.snapshot_threshold_ratio.max(0.0)
        };

        let exceeds_threshold = !coalesced.is_empty()
            && (coalesced.len() as f64) > (self.state.len() as f64) * ratio;

        if exceeds_threshold {
            self.snapshots_served += 1;
            return SyncPacket::FullSnapshot {
                seq: self.current_seq,
                state: self.state.clone(),
                reason: SnapshotReason::ThresholdExceeded,
            };
        }

        let saved = raw_count.saturating_sub(coalesced.len()) as u64;
        self.coalesced_mutations += saved;
        self.deltas_served += 1;
        SyncPacket::Delta {
            from_seq: client_last_seq,
            to_seq: self.current_seq,
            mutations: coalesced,
        }
    }

    /// Returns a snapshot of the engine's operational statistics.
    pub fn stats(&self) -> SyncStats {
        SyncStats {
            current_seq: self.current_seq,
            state_keys: self.state.len(),
            log_len: self.mutation_log.len(),
            evicted_through_seq: self.evicted_through_seq,
            total_mutations: self.total_mutations,
            total_evicted: self.total_evicted,
            deltas_served: self.deltas_served,
            snapshots_served: self.snapshots_served,
            coalesced_mutations: self.coalesced_mutations,
        }
    }

    fn push_mutation(&mut self, mutation: SyncMutation) {
        self.total_mutations += 1;
        if self.config.max_log_entries == 0 {
            self.evicted_through_seq = self.evicted_through_seq.max(mutation.seq());
            self.total_evicted += 1;
            return;
        }
        self.mutation_log.push_back(mutation);
        while self.mutation_log.len() > self.config.max_log_entries {
            if let Some(evicted) = self.mutation_log.pop_front() {
                self.evicted_through_seq = self.evicted_through_seq.max(evicted.seq());
                self.total_evicted += 1;
            }
        }
    }
}

/// Applies a [`SyncPacket`] to a client-side replica map and revision cursor.
///
/// Returns the number of mutations applied (or keys loaded for a full snapshot).
pub fn apply_sync_packet(
    replica_state: &mut BTreeMap<String, Vec<u8>>,
    local_seq: &mut u64,
    packet: &SyncPacket,
) -> Result<usize, SyncApplyError> {
    match packet {
        SyncPacket::FullSnapshot { seq, state, .. } => {
            *replica_state = state.clone();
            *local_seq = *seq;
            Ok(replica_state.len())
        }
        SyncPacket::Delta {
            from_seq,
            to_seq,
            mutations,
        } => {
            if *local_seq != *from_seq {
                return Err(SyncApplyError::SequenceMismatch {
                    expected: *local_seq,
                    got: *from_seq,
                });
            }
            for mutation in mutations {
                match mutation {
                    SyncMutation::Upsert { key, value, .. } => {
                        replica_state.insert(key.clone(), value.clone());
                    }
                    SyncMutation::Delete { key, .. } => {
                        replica_state.remove(key);
                    }
                }
            }
            *local_seq = *to_seq;
            Ok(mutations.len())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coalesces_redundant_key_updates_latest_write_wins() {
        let mut engine = DeltaSyncEngine::new(DeltaSyncConfig {
            max_log_entries: 64,
            snapshot_threshold_ratio: 0.75,
        });

        // Seed 6 stable keys so delta of 2 keys stays well below 0.75 threshold.
        for i in 0..6 {
            engine.upsert(format!("base:{i}"), format!("v{i}").into_bytes());
        }
        let baseline_seq = engine.current_seq();

        // Client syncs baseline via snapshot (delta 6 > 6 * 0.75).
        let mut replica = BTreeMap::new();
        let mut client_seq = 0;
        let initial = engine.compute_sync(client_seq);
        assert!(matches!(
            initial,
            SyncPacket::FullSnapshot {
                reason: SnapshotReason::ThresholdExceeded,
                ..
            }
        ));
        apply_sync_packet(&mut replica, &mut client_seq, &initial).unwrap();
        assert_eq!(client_seq, baseline_seq);

        // Perform multiple redundant writes to the same keys.
        engine.upsert("base:0", b"v0-a".to_vec());
        engine.upsert("base:0", b"v0-b".to_vec());
        let final_k0_seq = engine.upsert("base:0", b"v0-final".to_vec());
        engine.upsert("base:1", b"v1-temp".to_vec());
        let final_k1_seq = engine.delete("base:1").unwrap();

        let packet = engine.compute_sync(client_seq);
        match &packet {
            SyncPacket::Delta {
                from_seq,
                to_seq,
                mutations,
            } => {
                assert_eq!(*from_seq, baseline_seq);
                assert_eq!(*to_seq, final_k1_seq);
                assert_eq!(mutations.len(), 2);
                assert_eq!(
                    mutations[0],
                    SyncMutation::Upsert {
                        seq: final_k0_seq,
                        key: "base:0".to_string(),
                        value: b"v0-final".to_vec(),
                    }
                );
                assert_eq!(
                    mutations[1],
                    SyncMutation::Delete {
                        seq: final_k1_seq,
                        key: "base:1".to_string(),
                    }
                );
            }
            other => panic!("expected Delta, got {other:?}"),
        }

        // Verify replica converges identically to server state.
        apply_sync_packet(&mut replica, &mut client_seq, &packet).unwrap();
        assert_eq!(replica, *engine.state());
        assert_eq!(client_seq, engine.current_seq());
        assert_eq!(engine.stats().coalesced_mutations, 3);
    }

    #[test]
    fn falls_back_to_full_snapshot_when_client_seq_is_evicted() {
        let mut engine = DeltaSyncEngine::new(DeltaSyncConfig {
            max_log_entries: 3,
            snapshot_threshold_ratio: 1.0,
        });

        let s1 = engine.upsert("k1", b"1".to_vec());
        let s2 = engine.upsert("k2", b"2".to_vec());
        let _s3 = engine.upsert("k3", b"3".to_vec());
        let _s4 = engine.upsert("k4", b"4".to_vec());
        let s5 = engine.upsert("k5", b"5".to_vec());

        // Log retains [s3, s4, s5]; evicted_through_seq == s2 (2).
        assert_eq!(engine.evicted_through_seq(), s2);

        // Client at s1 (< evicted_through_seq) must receive FullSnapshot(HistoryEvicted).
        let pkt_evicted = engine.compute_sync(s1);
        match pkt_evicted {
            SyncPacket::FullSnapshot { seq, state, reason } => {
                assert_eq!(seq, s5);
                assert_eq!(reason, SnapshotReason::HistoryEvicted);
                assert_eq!(state.len(), 5);
            }
            other => panic!("expected FullSnapshot(HistoryEvicted), got {other:?}"),
        }

        // Client at s2 (== evicted_through_seq) still has all subsequent entries [s3, s4, s5].
        let pkt_boundary = engine.compute_sync(s2);
        match pkt_boundary {
            SyncPacket::Delta {
                from_seq,
                to_seq,
                mutations,
            } => {
                assert_eq!(from_seq, s2);
                assert_eq!(to_seq, s5);
                assert_eq!(mutations.len(), 3);
            }
            other => panic!("expected Delta at eviction boundary, got {other:?}"),
        }
    }

    #[test]
    fn falls_back_to_full_snapshot_when_delta_exceeds_threshold_ratio() {
        let mut engine = DeltaSyncEngine::new(DeltaSyncConfig {
            max_log_entries: 64,
            snapshot_threshold_ratio: 0.5,
        });

        for i in 0..10 {
            engine.upsert(format!("k{i}"), b"init".to_vec());
        }
        let base_seq = engine.current_seq();

        // Mutate 5 distinct keys (5 / 10 == 0.5, NOT strictly greater) -> Delta.
        for i in 0..5 {
            engine.upsert(format!("k{i}"), b"v2".to_vec());
        }
        let pkt_at_limit = engine.compute_sync(base_seq);
        assert!(matches!(pkt_at_limit, SyncPacket::Delta { ref mutations, .. } if mutations.len() == 5));

        // Mutate a 6th distinct key (6 / 10 == 0.6 > 0.5) -> FullSnapshot(ThresholdExceeded).
        engine.upsert("k5", b"v2".to_vec());
        let pkt_over_limit = engine.compute_sync(base_seq);
        match pkt_over_limit {
            SyncPacket::FullSnapshot { seq, state, reason } => {
                assert_eq!(seq, engine.current_seq());
                assert_eq!(reason, SnapshotReason::ThresholdExceeded);
                assert_eq!(state.len(), 10);
            }
            other => panic!("expected FullSnapshot(ThresholdExceeded), got {other:?}"),
        }
    }

    #[test]
    fn handles_up_to_date_and_ahead_clients_cleanly() {
        let mut engine = DeltaSyncEngine::default();
        let s1 = engine.upsert("a", b"1".to_vec());

        let up_to_date = engine.compute_sync(s1);
        assert_eq!(
            up_to_date,
            SyncPacket::Delta {
                from_seq: s1,
                to_seq: s1,
                mutations: Vec::new(),
            }
        );

        let ahead = engine.compute_sync(s1 + 99);
        assert!(matches!(
            ahead,
            SyncPacket::FullSnapshot {
                seq,
                reason: SnapshotReason::ClientAheadOfServer,
                ..
            } if seq == s1
        ));
    }

    #[test]
    fn state_vector_tracks_clients_and_compacts_acked_history() {
        let mut engine = DeltaSyncEngine::default();
        let s1 = engine.upsert("a", b"1".to_vec());
        let s2 = engine.upsert("b", b"2".to_vec());
        let s3 = engine.upsert("c", b"3".to_vec());

        engine.ack_client("phone-1", s2);
        engine.ack_client("tablet-2", s3);
        // Ack is monotonic and ignores regression.
        engine.ack_client("phone-1", s1);
        assert_eq!(engine.client_seq("phone-1"), Some(s2));
        assert_eq!(engine.min_client_seq(), Some(s2));

        let compacted = engine.compact_through_acked();
        assert_eq!(compacted, 2);
        assert_eq!(engine.evicted_through_seq(), s2);
        assert_eq!(engine.stats().log_len, 1);

        // phone-1 can still get delta (s2 -> s3).
        let pkt = engine.compute_sync_for_client("phone-1");
        assert!(matches!(
            pkt,
            SyncPacket::Delta {
                from_seq,
                to_seq,
                ref mutations
            } if from_seq == s2 && to_seq == s3 && mutations.len() == 1
        ));

        assert!(engine.remove_client("phone-1"));
        assert!(!engine.remove_client("phone-1"));
    }

    #[test]
    fn apply_sync_packet_rejects_mismatched_sequence() {
        let mut replica = BTreeMap::new();
        let mut local_seq = 5;
        let bad_delta = SyncPacket::Delta {
            from_seq: 3,
            to_seq: 4,
            mutations: Vec::new(),
        };
        let err = apply_sync_packet(&mut replica, &mut local_seq, &bad_delta).unwrap_err();
        assert_eq!(
            err,
            SyncApplyError::SequenceMismatch {
                expected: 5,
                got: 3
            }
        );
    }

    #[test]
    fn upsert_if_changed_and_delete_missing_are_noops() {
        let mut engine = DeltaSyncEngine::default();
        assert_eq!(engine.delete("missing"), None);
        assert_eq!(engine.current_seq(), 0);

        let s1 = engine.upsert_if_changed("k", b"same".to_vec());
        assert_eq!(s1, Some(1));
        assert_eq!(engine.upsert_if_changed("k", b"same".to_vec()), None);
        assert_eq!(engine.current_seq(), 1);
    }
}
