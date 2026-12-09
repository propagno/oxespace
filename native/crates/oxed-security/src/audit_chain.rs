//! Tamper-evident hash-chained security audit ledger (`oxed-security`).
//! Implements self-contained pure-Rust SHA-256 (FIPS 180-4) so every appended
//! [`AuditRecord`] commits to `seq | timestamp_ms | actor | action | target | decision | prev_hash`.
//! Supports chain verification, multi-predicate querying, and bounded retention
//! with genesis-anchor preservation.

/// Canonical genesis hash (64 zero hex characters) anchoring a fresh ledger.
pub const GENESIS_HASH: &str =
    "0000000000000000000000000000000000000000000000000000000000000000";

/// Single immutable entry in a tamper-evident [`AuditLedger`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditRecord {
    pub seq: u64,
    pub timestamp_ms: u64,
    pub actor: String,
    pub action: String,
    pub target: String,
    pub decision: String,
    pub prev_hash: String,
    pub entry_hash: String,
}

/// Filter predicates for [`AuditLedger::query`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AuditFilter {
    pub actor: Option<String>,
    pub action: Option<String>,
    pub target_prefix: Option<String>,
    pub decision: Option<String>,
    pub since_ms: Option<u64>,
    pub until_ms: Option<u64>,
    pub min_seq: Option<u64>,
    pub max_seq: Option<u64>,
    pub limit: Option<usize>,
}

/// Verification report returned by [`AuditLedger::verify_chain`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChainVerification {
    pub valid: bool,
    pub checked_records: usize,
    pub first_invalid_seq: Option<u64>,
    pub reason: Option<String>,
}

/// In-memory tamper-evident hash-chained audit ledger with optional bounded retention.
#[derive(Debug, Clone)]
pub struct AuditLedger {
    records: Vec<AuditRecord>,
    max_records: Option<usize>,
    genesis_anchor: String,
    anchor_seq: u64,
    next_seq: u64,
    head_hash: String,
    evicted_count: u64,
}

impl Default for AuditLedger {
    fn default() -> Self {
        Self::unbounded()
    }
}

impl AuditLedger {
    /// Creates an unbounded audit ledger anchored at [`GENESIS_HASH`].
    pub fn unbounded() -> Self {
        Self {
            records: Vec::new(),
            max_records: None,
            genesis_anchor: GENESIS_HASH.to_string(),
            anchor_seq: 0,
            next_seq: 1,
            head_hash: GENESIS_HASH.to_string(),
            evicted_count: 0,
        }
    }

    /// Creates a bounded audit ledger retaining at most `max_records` entries.
    ///
    /// When retention evicts the oldest record(s), `genesis_anchor` and `anchor_seq`
    /// advance to the last evicted record so the remaining chain stays cryptographically verifiable.
    /// Passing `0` is treated as `1` to guarantee at least one record can be retained.
    pub fn with_max_records(max_records: usize) -> Self {
        let cap = max_records.max(1);
        Self {
            records: Vec::with_capacity(cap.min(1024)),
            max_records: Some(cap),
            genesis_anchor: GENESIS_HASH.to_string(),
            anchor_seq: 0,
            next_seq: 1,
            head_hash: GENESIS_HASH.to_string(),
            evicted_count: 0,
        }
    }

    /// Appends a new audit record, computing its SHA-256 chain hash and enforcing bounded retention.
    pub fn append(
        &mut self,
        timestamp_ms: u64,
        actor: impl Into<String>,
        action: impl Into<String>,
        target: impl Into<String>,
        decision: impl Into<String>,
    ) -> &AuditRecord {
        let seq = self.next_seq;
        let actor = actor.into();
        let action = action.into();
        let target = target.into();
        let decision = decision.into();
        let prev_hash = self.head_hash.clone();
        let entry_hash = compute_entry_hash(
            seq,
            timestamp_ms,
            &actor,
            &action,
            &target,
            &decision,
            &prev_hash,
        );

        let record = AuditRecord {
            seq,
            timestamp_ms,
            actor,
            action,
            target,
            decision,
            prev_hash,
            entry_hash: entry_hash.clone(),
        };

        self.records.push(record);
        self.head_hash = entry_hash;
        self.next_seq = self.next_seq.saturating_add(1);

        if let Some(limit) = self.max_records {
            if self.records.len() > limit {
                let overflow = self.records.len() - limit;
                let last_evicted = &self.records[overflow - 1];
                self.genesis_anchor = last_evicted.entry_hash.clone();
                self.anchor_seq = last_evicted.seq;
                self.evicted_count = self.evicted_count.saturating_add(overflow as u64);
                self.records.drain(0..overflow);
            }
        }

        self.records.last().expect("record was just pushed")
    }

    /// Verifies cryptographic integrity across all retained records:
    /// - Strictly monotonic sequence numbers (`anchor_seq + 1`, `+ 2`, ...)
    /// - Unbroken `prev_hash` linkage starting from `genesis_anchor`
    /// - Exact SHA-256 recomputation match for every record's `entry_hash`
    /// - Final `entry_hash` matches `head_hash`
    pub fn verify_chain(&self) -> ChainVerification {
        if self.records.is_empty() {
            if self.head_hash != self.genesis_anchor {
                return ChainVerification {
                    valid: false,
                    checked_records: 0,
                    first_invalid_seq: None,
                    reason: Some("head_hash_mismatch_on_empty_ledger".to_string()),
                };
            }
            return ChainVerification {
                valid: true,
                checked_records: 0,
                first_invalid_seq: None,
                reason: None,
            };
        }

        let mut expected_prev = self.genesis_anchor.as_str();
        let mut expected_seq = self.anchor_seq.saturating_add(1);

        for (idx, rec) in self.records.iter().enumerate() {
            if rec.seq != expected_seq {
                return ChainVerification {
                    valid: false,
                    checked_records: idx,
                    first_invalid_seq: Some(rec.seq),
                    reason: Some(format!(
                        "non_monotonic_sequence: expected {expected_seq}, found {}",
                        rec.seq
                    )),
                };
            }

            if rec.prev_hash != expected_prev {
                return ChainVerification {
                    valid: false,
                    checked_records: idx,
                    first_invalid_seq: Some(rec.seq),
                    reason: Some("broken_prev_hash_link".to_string()),
                };
            }

            let recomputed = compute_entry_hash(
                rec.seq,
                rec.timestamp_ms,
                &rec.actor,
                &rec.action,
                &rec.target,
                &rec.decision,
                &rec.prev_hash,
            );
            if rec.entry_hash != recomputed {
                return ChainVerification {
                    valid: false,
                    checked_records: idx,
                    first_invalid_seq: Some(rec.seq),
                    reason: Some("entry_hash_mismatch".to_string()),
                };
            }

            expected_prev = rec.entry_hash.as_str();
            expected_seq = expected_seq.saturating_add(1);
        }

        if let Some(last) = self.records.last() {
            if last.entry_hash != self.head_hash {
                return ChainVerification {
                    valid: false,
                    checked_records: self.records.len(),
                    first_invalid_seq: Some(last.seq),
                    reason: Some("head_hash_mismatch".to_string()),
                };
            }
        }

        ChainVerification {
            valid: true,
            checked_records: self.records.len(),
            first_invalid_seq: None,
            reason: None,
        }
    }

    /// Queries retained records matching all populated predicates in `filter`.
    pub fn query(&self, filter: &AuditFilter) -> Vec<&AuditRecord> {
        let iter = self.records.iter().filter(|rec| {
            if let Some(ref actor) = filter.actor {
                if &rec.actor != actor {
                    return false;
                }
            }
            if let Some(ref action) = filter.action {
                if &rec.action != action {
                    return false;
                }
            }
            if let Some(ref prefix) = filter.target_prefix {
                if !rec.target.starts_with(prefix) {
                    return false;
                }
            }
            if let Some(ref decision) = filter.decision {
                if &rec.decision != decision {
                    return false;
                }
            }
            if let Some(since) = filter.since_ms {
                if rec.timestamp_ms < since {
                    return false;
                }
            }
            if let Some(until) = filter.until_ms {
                if rec.timestamp_ms > until {
                    return false;
                }
            }
            if let Some(min_seq) = filter.min_seq {
                if rec.seq < min_seq {
                    return false;
                }
            }
            if let Some(max_seq) = filter.max_seq {
                if rec.seq > max_seq {
                    return false;
                }
            }
            true
        });

        match filter.limit {
            Some(limit) => iter.take(limit).collect(),
            None => iter.collect(),
        }
    }

    /// Returns all currently retained records in sequence order.
    pub fn records(&self) -> &[AuditRecord] {
        &self.records
    }

    /// Returns the number of currently retained records.
    pub fn len(&self) -> usize {
        self.records.len()
    }

    /// Returns true if no records are currently retained.
    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }

    /// Returns the current chain head hash.
    pub fn head_hash(&self) -> &str {
        &self.head_hash
    }

    /// Returns the genesis anchor hash (either [`GENESIS_HASH`] or the last evicted record's hash).
    pub fn genesis_anchor(&self) -> &str {
        &self.genesis_anchor
    }

    /// Returns the sequence number of the last evicted record (`0` if none evicted).
    pub fn anchor_seq(&self) -> u64 {
        self.anchor_seq
    }

    /// Returns the total number of records evicted due to bounded retention.
    pub fn evicted_count(&self) -> u64 {
        self.evicted_count
    }
}

/// Computes the canonical SHA-256 entry hash for an audit record's fields.
pub fn compute_entry_hash(
    seq: u64,
    timestamp_ms: u64,
    actor: &str,
    action: &str,
    target: &str,
    decision: &str,
    prev_hash: &str,
) -> String {
    // Length-prefixed canonical serialization prevents field-boundary ambiguity
    // while committing to `seq | timestamp_ms | actor | action | target | decision | prev_hash`.
    let payload = format!(
        "{seq}|{timestamp_ms}|{}:{}|{}:{}|{}:{}|{}:{}|{prev_hash}",
        actor.len(),
        actor,
        action.len(),
        action,
        target.len(),
        target,
        decision.len(),
        decision,
    );
    sha256_hex(payload.as_bytes())
}

// ---------------------------------------------------------------------------
// Self-contained pure-Rust SHA-256 (FIPS 180-4)
// ---------------------------------------------------------------------------

const SHA256_H_INIT: [u32; 8] = [
    0x6a09_e667, 0xbb67_ae85, 0x3c6e_f372, 0xa54f_f53a,
    0x510e_527f, 0x9b05_688c, 0x1f83_d9ab, 0x5be0_cd19,
];

const SHA256_K: [u32; 64] = [
    0x428a_2f98, 0x7137_4491, 0xb5c0_fbcf, 0xe9b5_dba5,
    0x3956_c25b, 0x59f1_11f1, 0x923f_82a4, 0xab1c_5ed5,
    0xd807_aa98, 0x1283_5b01, 0x2431_85be, 0x550c_7dc3,
    0x72be_5d74, 0x80de_b1fe, 0x9bdc_06a7, 0xc19b_f174,
    0xe49b_69c1, 0xefbe_4786, 0x0fc1_9dc6, 0x240c_a1cc,
    0x2de9_2c6f, 0x4a74_84aa, 0x5cb0_a9dc, 0x76f9_88da,
    0x983e_5152, 0xa831_c66d, 0xb003_27c8, 0xbf59_7fc7,
    0xc6e0_0bf3, 0xd5a7_9147, 0x06ca_6351, 0x1429_2967,
    0x27b7_0a85, 0x2e1b_2138, 0x4d2c_6dfc, 0x5338_0d13,
    0x650a_7354, 0x766a_0abb, 0x81c2_c92e, 0x9272_2c85,
    0xa2bf_e8a1, 0xa81a_664b, 0xc24b_8b70, 0xc76c_51a3,
    0xd192_e819, 0xd699_0624, 0xf40e_3585, 0x106a_a070,
    0x19a4_c116, 0x1e37_6c08, 0x2748_774c, 0x34b0_bcb5,
    0x391c_0cb3, 0x4ed8_aa4a, 0x5b9c_ca4f, 0x682e_6ff3,
    0x748f_82ee, 0x78a5_636f, 0x84c8_7814, 0x8cc7_0208,
    0x90be_fffa, 0xa450_6ceb, 0xbef9_a3f7, 0xc671_78f2,
];

/// Computes the SHA-256 digest of `data` as a 64-character lowercase hexadecimal string.
pub fn sha256_hex(data: &[u8]) -> String {
    let digest = sha256_bytes(data);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// Computes the raw 32-byte SHA-256 digest of `data`.
pub fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(data.len() + 72);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while padded.len() % 64 != 56 {
        padded.push(0x00);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut state = SHA256_H_INIT;
    let mut w = [0u32; 64];

    for chunk in padded.chunks_exact(64) {
        for (i, word) in chunk.chunks_exact(4).enumerate() {
            w[i] = u32::from_be_bytes([word[0], word[1], word[2], word[3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = state;

        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    let mut out = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        out[i * 4..(i + 1) * 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_nist_fips_180_4_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn append_and_verify_valid_chain() {
        let mut ledger = AuditLedger::unbounded();
        assert!(ledger.verify_chain().valid);
        assert_eq!(ledger.genesis_anchor(), GENESIS_HASH);

        let r1 = ledger
            .append(1_000, "agent-1", "fs.read", "/workspace/src/lib.rs", "allow")
            .clone();
        let r2 = ledger
            .append(1_050, "agent-1", "net.connect", "169.254.169.254:80", "deny")
            .clone();
        let r3 = ledger
            .append(1_100, "agent-2", "env.read", "GITHUB_TOKEN", "deny")
            .clone();

        assert_eq!(r1.seq, 1);
        assert_eq!(r1.prev_hash, GENESIS_HASH);
        assert_eq!(r2.prev_hash, r1.entry_hash);
        assert_eq!(r3.prev_hash, r2.entry_hash);
        assert_eq!(ledger.head_hash(), r3.entry_hash);

        let check = ledger.verify_chain();
        assert!(check.valid);
        assert_eq!(check.checked_records, 3);
        assert_eq!(check.first_invalid_seq, None);
        assert_eq!(check.reason, None);
    }

    #[test]
    fn detects_tampered_field_broken_link_and_non_monotonic_sequence() {
        let mut base = AuditLedger::unbounded();
        base.append(100, "alice", "fs.write", "/workspace/a.txt", "allow");
        base.append(200, "bob", "net.egress", "api.github.com:443", "allow");
        base.append(300, "carol", "env.read", "AWS_SECRET_ACCESS_KEY", "deny");

        // 1. Tampered decision field on record 2.
        let mut tampered_field = base.clone();
        tampered_field.records[1].decision = "deny".to_string();
        let v1 = tampered_field.verify_chain();
        assert!(!v1.valid);
        assert_eq!(v1.first_invalid_seq, Some(2));
        assert_eq!(v1.reason.as_deref(), Some("entry_hash_mismatch"));

        // 2. Broken prev_hash link on record 3.
        let mut broken_link = base.clone();
        broken_link.records[2].prev_hash = "deadbeef".repeat(8);
        let v2 = broken_link.verify_chain();
        assert!(!v2.valid);
        assert_eq!(v2.first_invalid_seq, Some(3));
        assert_eq!(v2.reason.as_deref(), Some("broken_prev_hash_link"));

        // 3. Non-monotonic sequence number on record 2.
        let mut bad_seq = base.clone();
        bad_seq.records[1].seq = 5;
        let v3 = bad_seq.verify_chain();
        assert!(!v3.valid);
        assert_eq!(v3.first_invalid_seq, Some(5));
        assert!(v3.reason.unwrap_or_default().starts_with("non_monotonic_sequence"));

        // 4. Head hash tampering.
        let mut bad_head = base;
        bad_head.head_hash = GENESIS_HASH.to_string();
        let v4 = bad_head.verify_chain();
        assert!(!v4.valid);
        assert_eq!(v4.reason.as_deref(), Some("head_hash_mismatch"));
    }

    #[test]
    fn bounded_retention_preserves_genesis_anchor_and_verifiability() {
        let mut ledger = AuditLedger::with_max_records(3);
        let mut hashes = Vec::new();
        for i in 1..=6u64 {
            let rec = ledger.append(
                i * 100,
                "worker",
                "fs.read",
                format!("/workspace/file_{i}.rs"),
                "allow",
            );
            hashes.push(rec.entry_hash.clone());
        }

        assert_eq!(ledger.len(), 3);
        assert_eq!(ledger.evicted_count(), 3);
        assert_eq!(ledger.anchor_seq(), 3);
        // Genesis anchor must equal the entry_hash of the 3rd (last evicted) record.
        assert_eq!(ledger.genesis_anchor(), hashes[2]);
        assert_eq!(ledger.records()[0].seq, 4);
        assert_eq!(ledger.records()[0].prev_hash, hashes[2]);

        let check = ledger.verify_chain();
        assert!(check.valid, "bounded chain should remain verifiable: {check:?}");
        assert_eq!(check.checked_records, 3);
    }

    #[test]
    fn query_filters_by_actor_action_target_decision_time_seq_and_limit() {
        let mut ledger = AuditLedger::unbounded();
        ledger.append(100, "agent-a", "fs.read", "/workspace/src/a.rs", "allow");
        ledger.append(200, "agent-a", "fs.write", "/workspace/.env", "deny");
        ledger.append(300, "agent-b", "fs.read", "/workspace/src/b.rs", "allow");
        ledger.append(400, "agent-a", "net.egress", "api.github.com:443", "allow");

        let denied = ledger.query(&AuditFilter {
            decision: Some("deny".to_string()),
            ..Default::default()
        });
        assert_eq!(denied.len(), 1);
        assert_eq!(denied[0].seq, 2);

        let src_reads = ledger.query(&AuditFilter {
            action: Some("fs.read".to_string()),
            target_prefix: Some("/workspace/src/".to_string()),
            ..Default::default()
        });
        assert_eq!(src_reads.len(), 2);

        let limited = ledger.query(&AuditFilter {
            actor: Some("agent-a".to_string()),
            since_ms: Some(150),
            until_ms: Some(450),
            limit: Some(1),
            ..Default::default()
        });
        assert_eq!(limited.len(), 1);
        assert_eq!(limited[0].seq, 2);
    }
}
