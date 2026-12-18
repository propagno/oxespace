//! Optional Linux diagnostics. Only receive scoped PIDs from getResourceUsage.
//! Expensive page table walks never occupy a PTY reader or a monitor slot.
use super::rollup::{parse, start_ticks, Counters};
use crate::protocol::ResourceSample;
use std::collections::HashMap;
use std::fs;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::oneshot;

const INTERVAL: Duration = Duration::from_secs(15);
const MAX_AGE: Duration = Duration::from_secs(30);
const BUDGET: Duration = Duration::from_secs(2);
const MAX_PROCESSES: usize = 512;

struct Reading {
    ticks: u64,
    sampled_at: u64,
    counters: Counters,
}

type Batch = HashMap<(u32, u64), Reading>;

#[derive(Default)]
pub(super) struct Collector {
    last_start: Option<Instant>,
    pending: Option<oneshot::Receiver<Batch>>,
    cache: Batch,
}

fn now_ms() -> Option<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis()
        .try_into()
        .ok()
}

fn ticks(pid: u32) -> Option<u64> {
    start_ticks(&fs::read(format!("/proc/{pid}/stat")).ok()?)
}

fn read(pid: u32, started: u64, boot: u64, hz: u64) -> Option<Reading> {
    let before = ticks(pid)?;
    // sysinfo 0.33 exposes boot time + whole seconds. Use the raw tick
    // identity across the expensive read and again on every cache hit.
    if boot.checked_add(before.checked_div(hz)?)? != started {
        return None;
    }
    let sampled_at = now_ms()?;
    let counters = parse(&fs::read_to_string(format!("/proc/{pid}/smaps_rollup")).ok()?)?;
    if ticks(pid)? != before {
        return None;
    }
    Some(Reading {
        ticks: before,
        sampled_at,
        counters,
    })
}

fn measure(ids: Vec<(u32, u64)>, start: Instant, tx: oneshot::Sender<Batch>) {
    // SAFETY: sysconf accepts the standard integer selector and no pointers.
    // Reject an unsupported selector, a clock error or zero before division.
    let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
    let boot = sysinfo::System::boot_time();
    if hz <= 0 || boot == 0 {
        return;
    }
    let mut batch = Batch::with_capacity(ids.len());
    for (pid, started) in ids {
        // A single kernel read cannot be preempted here. Stop between PIDs.
        if tx.is_closed() || start.elapsed() >= BUDGET {
            break;
        }
        if let Some(row) = read(pid, started, boot, hz as u64) {
            batch.insert((pid, started), row);
        }
    }
    let _ = tx.send(batch);
}

impl Collector {
    // Called on the daemon's existing serialized blocking sample worker.
    // The oneshot has one result slot and there is no queue of future scans.
    pub(super) fn enrich(&mut self, samples: &mut [ResourceSample]) {
        if let Some(rx) = &mut self.pending {
            match rx.try_recv() {
                Ok(batch) => {
                    self.cache = batch;
                    self.pending = None;
                }
                Err(oneshot::error::TryRecvError::Closed) => {
                    self.cache.clear();
                    self.pending = None;
                }
                Err(oneshot::error::TryRecvError::Empty) => {}
            }
        }
        let now = now_ms();
        for sample in samples.iter_mut() {
            sample.pss_requested = Some(true);
            let Some(row) = self.cache.get(&(sample.pid, sample.started)) else {
                continue;
            };
            let age = now.and_then(|n| n.checked_sub(row.sampled_at));
            if !matches!(age, Some(ms) if u128::from(ms) <= MAX_AGE.as_millis())
                || ticks(sample.pid) != Some(row.ticks)
            {
                continue;
            }
            sample.pss_bytes = Some(row.counters.pss);
            sample.swap_pss_bytes = row.counters.swap_pss;
            sample.private_resident_bytes = Some(row.counters.private);
            sample.pss_sampled_at = Some(row.sampled_at);
        }

        if samples.is_empty()
            || self.pending.is_some()
            || self.last_start.is_some_and(|at| at.elapsed() < INTERVAL)
        {
            return;
        }
        let ids = samples
            .iter()
            .take(MAX_PROCESSES)
            .map(|s| (s.pid, s.started))
            .collect();
        let (tx, rx) = oneshot::channel();
        let start = Instant::now();
        self.pending = Some(rx);
        self.last_start = Some(start);
        tokio::task::spawn_blocking(move || measure(ids, start, tx));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn real_scoped_rollup_has_no_blocking_warmup_or_stale_identity() {
        let pid = std::process::id();
        let mut report =
            crate::metrics::ResourceCollector::new().collect(&Default::default(), None);
        report.samples.retain(|s| s.pid == pid);
        assert_eq!(report.samples.len(), 1);
        let original = report.samples;
        let mut rows = original.clone();
        let mut collector = Collector::default();
        collector.enrich(&mut rows);
        assert_eq!(rows[0].pss_requested, Some(true));
        assert_eq!(rows[0].pss_bytes, None);
        let start = collector.last_start;
        collector.cache =
            tokio::time::timeout(Duration::from_secs(5), collector.pending.take().unwrap())
                .await
                .unwrap()
                .unwrap();
        collector.enrich(&mut rows);
        assert!(rows[0].pss_bytes.unwrap() > 0);
        assert!(rows[0].private_resident_bytes.is_some());
        assert_eq!(rows[0].memory_bytes, original[0].memory_bytes);
        assert_eq!(collector.last_start, start);
        assert!(collector.pending.is_none());
        let key = (pid, original[0].started);
        collector.cache.get_mut(&key).unwrap().ticks += 1;
        rows.clone_from(&original);
        collector.enrich(&mut rows);
        assert_eq!(rows[0].pss_bytes, None);
        assert_eq!(rows[0].private_resident_bytes, None);
        let reading = collector.cache.get_mut(&key).unwrap();
        reading.ticks -= 1;
        reading.sampled_at = 1;
        collector.enrich(&mut rows);
        assert_eq!(rows[0].pss_sampled_at, None);
    }

    #[tokio::test]
    #[ignore = "Linux benchmark with eight disposable processes and readable smaps_rollup"]
    async fn compare_eight_children_against_procfs() {
        use std::process::{Child, Command};
        struct Owned(Child);
        impl Drop for Owned {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let children: Vec<_> = (0..8)
            .map(|_| Owned(Command::new("sleep").arg("30").spawn().unwrap()))
            .collect();
        tokio::time::sleep(Duration::from_millis(150)).await;
        let mut rows = crate::metrics::ResourceCollector::new()
            .collect(&Default::default(), None)
            .samples;
        rows.retain(|r| children.iter().any(|c| c.0.id() == r.pid));
        assert_eq!(rows.len(), children.len());
        let mut collector = Collector::default();
        let start = Instant::now();
        collector.enrich(&mut rows);
        collector.cache =
            tokio::time::timeout(Duration::from_secs(5), collector.pending.take().unwrap())
                .await
                .unwrap()
                .unwrap();
        collector.enrich(&mut rows);
        let elapsed = start.elapsed();
        let mut measured = 0_u64;
        let mut reference = 0_u64;
        for row in rows {
            measured += row.pss_bytes.unwrap();
            let raw = fs::read_to_string(format!("/proc/{}/smaps_rollup", row.pid)).unwrap();
            let kib = raw
                .lines()
                .find_map(|line| line.strip_prefix("Pss:"))
                .unwrap()
                .split_whitespace()
                .next()
                .unwrap()
                .parse::<u64>()
                .unwrap();
            reference += kib * 1024;
        }
        eprintln!("8 children: PSS {measured} B, reference {reference} B, elapsed {elapsed:?}");
        assert!(reference > 0 && measured.abs_diff(reference) * 100 < reference * 5);
    }

    #[test]
    fn vanished_or_unmatched_process_has_no_private_counters() {
        let boot = sysinfo::System::boot_time();
        assert!(read(u32::MAX, boot, boot, 100).is_none());
        assert!(read(std::process::id(), 1, boot, 100).is_none());
    }
}
