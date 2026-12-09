//! High-throughput append-only NDJSON Write-Ahead Log (`JournalWal`) with
//! pure-Rust IEEE CRC32 framing (`<crc32_hex>|<json>\n`), atomic batch append,
//! corruption-tolerant tail recovery, and atomic compaction.

use serde::{de::DeserializeOwned, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{self, BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

const CRC32_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut crc = i as u32;
        let mut j = 0;
        while j < 8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
            j += 1;
        }
        table[i] = crc;
        i += 1;
    }
    table
};

static COMPACT_SEQ: AtomicU64 = AtomicU64::new(0);

/// Pure-Rust IEEE 802.3 CRC32 checksum.
pub fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in bytes {
        let idx = ((crc ^ (b as u32)) & 0xFF) as usize;
        crc = (crc >> 8) ^ CRC32_TABLE[idx];
    }
    !crc
}

/// Result of reading a WAL file with corruption-tolerant recovery.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalRecoveryResult<T> {
    pub records: Vec<T>,
    pub valid_lines: usize,
    pub corrupted_lines: usize,
}

/// Summary of a WAL compaction pass.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CompactionStats {
    pub kept_records: usize,
    pub dropped_records: usize,
    pub corrupted_discarded: usize,
}

/// Append-only NDJSON Write-Ahead Log with per-record IEEE CRC32 checksums.
#[derive(Debug, Clone)]
pub struct JournalWal {
    path: PathBuf,
}

fn encode_records_batch<T: Serialize>(records: &[T]) -> io::Result<Vec<u8>> {
    let mut buf = Vec::with_capacity(records.len().saturating_mul(128));
    for record in records {
        let json = serde_json::to_string(record)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        let checksum = crc32_ieee(json.as_bytes());
        write!(&mut buf, "{checksum:08x}|{json}\n")?;
    }
    Ok(buf)
}

impl JournalWal {
    /// Opens or creates a WAL file at `path`, creating parent directories if needed.
    pub fn open(path: impl Into<PathBuf>) -> io::Result<Self> {
        let path = path.into();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        }
        OpenOptions::new().create(true).append(true).open(&path)?;
        Ok(Self { path })
    }

    /// Returns the filesystem path of the WAL.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Appends a single record atomically.
    pub fn append<T: Serialize>(&self, record: &T) -> io::Result<usize> {
        self.append_batch(std::slice::from_ref(record))
    }

    /// Serializes all records in memory first, then writes the entire batch in one append + sync.
    pub fn append_batch<T: Serialize>(&self, records: &[T]) -> io::Result<usize> {
        if records.is_empty() {
            return Ok(0);
        }
        let encoded = encode_records_batch(records)?;
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)?;
        file.write_all(&encoded)?;
        file.sync_data()?;
        Ok(encoded.len())
    }

    /// Reads all valid checksum-verified records, skipping corrupted or truncated lines.
    pub fn read_recover<T: DeserializeOwned>(&self) -> io::Result<WalRecoveryResult<T>> {
        if !self.path.exists() {
            return Ok(WalRecoveryResult {
                records: Vec::new(),
                valid_lines: 0,
                corrupted_lines: 0,
            });
        }

        let file = fs::File::open(&self.path)?;
        let mut reader = BufReader::new(file);
        let mut records = Vec::new();
        let mut valid_lines = 0usize;
        let mut corrupted_lines = 0usize;
        let mut raw_line = Vec::new();

        loop {
            raw_line.clear();
            let read = reader.read_until(b'\n', &mut raw_line)?;
            if read == 0 {
                break;
            }
            while matches!(raw_line.last(), Some(b'\n' | b'\r')) {
                raw_line.pop();
            }
            if raw_line.is_empty() {
                continue;
            }

            let Ok(line) = std::str::from_utf8(&raw_line) else {
                corrupted_lines += 1;
                continue;
            };
            let Some((crc_hex, json_part)) = line.split_once('|') else {
                corrupted_lines += 1;
                continue;
            };
            if crc_hex.len() != 8 {
                corrupted_lines += 1;
                continue;
            }
            let Ok(expected_crc) = u32::from_str_radix(crc_hex, 16) else {
                corrupted_lines += 1;
                continue;
            };
            if crc32_ieee(json_part.as_bytes()) != expected_crc {
                corrupted_lines += 1;
                continue;
            }
            match serde_json::from_str::<T>(json_part) {
                Ok(record) => {
                    records.push(record);
                    valid_lines += 1;
                }
                Err(_) => {
                    corrupted_lines += 1;
                }
            }
        }

        Ok(WalRecoveryResult {
            records,
            valid_lines,
            corrupted_lines,
        })
    }

    /// Compacts the WAL by retaining only valid records matching `keep` and atomically replacing the file.
    pub fn compact<T, F>(&self, mut keep: F) -> io::Result<CompactionStats>
    where
        T: Serialize + DeserializeOwned,
        F: FnMut(&T) -> bool,
    {
        let recovered = self.read_recover::<T>()?;
        let total_valid = recovered.records.len();
        let kept: Vec<T> = recovered.records.into_iter().filter(|r| keep(r)).collect();
        let kept_records = kept.len();
        let dropped_records = total_valid - kept_records;

        let encoded = encode_records_batch(&kept)?;
        let seq = COMPACT_SEQ.fetch_add(1, Ordering::Relaxed);
        let file_name = self
            .path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("journal.wal");
        let tmp_path = self
            .path
            .with_file_name(format!("{file_name}.compact.{}.{seq}.tmp", std::process::id()));

        {
            let mut tmp_file = OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .open(&tmp_path)?;
            tmp_file.write_all(&encoded)?;
            tmp_file.sync_data()?;
        }

        fs::rename(&tmp_path, &self.path)?;

        Ok(CompactionStats {
            kept_records,
            dropped_records,
            corrupted_discarded: recovered.corrupted_lines,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    static TEST_SEQ: AtomicU64 = AtomicU64::new(0);

    #[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
    struct TestEvent {
        id: u64,
        kind: String,
        active: bool,
    }

    fn temp_wal_path(label: &str) -> PathBuf {
        let seq = TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!(
            "oxed_runtime_wal_{label}_{}_{seq}.ndjson",
            std::process::id()
        ))
    }

    #[test]
    fn ieee_crc32_matches_known_vector() {
        assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32_ieee(b""), 0x0000_0000);
    }

    #[test]
    fn appends_batch_and_recovers_records() {
        let path = temp_wal_path("batch");
        let wal = JournalWal::open(&path).expect("open wal");

        let events = vec![
            TestEvent {
                id: 1,
                kind: "created".into(),
                active: true,
            },
            TestEvent {
                id: 2,
                kind: "updated".into(),
                active: false,
            },
        ];
        let written = wal.append_batch(&events).expect("append batch");
        assert!(written > 0);

        let extra = TestEvent {
            id: 3,
            kind: "synced".into(),
            active: true,
        };
        wal.append(&extra).expect("append single");

        let recovered = wal.read_recover::<TestEvent>().expect("recover");
        assert_eq!(recovered.valid_lines, 3);
        assert_eq!(recovered.corrupted_lines, 0);
        assert_eq!(recovered.records, vec![events[0].clone(), events[1].clone(), extra]);

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn tolerates_corrupted_lines_and_truncated_tail() {
        let path = temp_wal_path("corrupt");
        let wal = JournalWal::open(&path).expect("open wal");

        let first = TestEvent {
            id: 10,
            kind: "ok-1".into(),
            active: true,
        };
        let second = TestEvent {
            id: 20,
            kind: "ok-2".into(),
            active: true,
        };
        wal.append(&first).expect("append first");

        // Inject a checksum mismatch, a malformed line, and a truncated tail without newline.
        {
            let mut f = OpenOptions::new().append(true).open(&path).expect("open raw");
            f.write_all(b"00000000|{\"id\":99,\"kind\":\"tampered\",\"active\":true}\n")
                .expect("write bad crc");
            f.write_all(b"not-even-framed\n").expect("write bad frame");
        }

        wal.append(&second).expect("append second");

        {
            let mut f = OpenOptions::new().append(true).open(&path).expect("open raw tail");
            f.write_all(b"deadbeef|{\"id\":30,\"kind\":\"trunc")
                .expect("write truncated tail");
        }

        let recovered = wal.read_recover::<TestEvent>().expect("recover");
        assert_eq!(recovered.valid_lines, 2);
        assert_eq!(recovered.corrupted_lines, 3);
        assert_eq!(recovered.records, vec![first, second]);

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn compacts_and_drops_unwanted_and_corrupted_records() {
        let path = temp_wal_path("compact");
        let wal = JournalWal::open(&path).expect("open wal");

        let events = vec![
            TestEvent {
                id: 1,
                kind: "keep".into(),
                active: true,
            },
            TestEvent {
                id: 2,
                kind: "drop".into(),
                active: false,
            },
            TestEvent {
                id: 3,
                kind: "keep".into(),
                active: true,
            },
        ];
        wal.append_batch(&events).expect("append batch");

        {
            let mut f = OpenOptions::new().append(true).open(&path).expect("open raw");
            f.write_all(b"badcrc00|{\"id\":4,\"kind\":\"broken\",\"active\":true}\n")
                .expect("write corrupt");
        }

        let stats = wal
            .compact::<TestEvent, _>(|ev| ev.active)
            .expect("compact wal");
        assert_eq!(
            stats,
            CompactionStats {
                kept_records: 2,
                dropped_records: 1,
                corrupted_discarded: 1,
            }
        );

        let after = wal.read_recover::<TestEvent>().expect("recover after compact");
        assert_eq!(after.valid_lines, 2);
        assert_eq!(after.corrupted_lines, 0);
        assert_eq!(after.records, vec![events[0].clone(), events[2].clone()]);

        let _ = fs::remove_file(&path);
    }
}
