//! Share one bounded Rayon pool across parallel reads instead of permanently
//! initializing its process-global pool on the first file scan.
use rayon::{ThreadPool, ThreadPoolBuilder};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

const IDLE: Duration = Duration::from_secs(30);

#[derive(Default)]
pub(super) struct Parallel(Mutex<Option<(Arc<ThreadPool>, Instant)>>);

impl Parallel {
    pub(super) fn acquire(&self, pressured: bool) -> Option<Arc<ThreadPool>> {
        let mut cache = self.0.lock().ok()?;
        if let Some((pool, used)) = &mut *cache {
            *used = Instant::now();
            return Some(pool.clone());
        }
        let threads = if pressured {
            1
        } else {
            let cpus = std::thread::available_parallelism().map_or(1, usize::from);
            let limit = std::env::var("RAYON_NUM_THREADS")
                .ok()
                .and_then(|v| v.parse::<usize>().ok())
                .filter(|n| *n > 0)
                .unwrap_or(4);
            cpus.saturating_sub(1).clamp(1, 4).min(limit)
        };
        let pool = Arc::new(ThreadPoolBuilder::new().num_threads(threads).build().ok()?);
        *cache = Some((pool.clone(), Instant::now()));
        Some(pool)
    }

    /// Trim on existing memory samples only. Never compete with pool startup
    /// or replace workers while an admitted request still uses them.
    pub(super) fn trim(&self, pressured: bool) {
        if let Ok(mut cache) = self.0.try_lock() {
            if let Some((pool, used)) = &mut *cache {
                if Arc::strong_count(pool) > 1 {
                    *used = Instant::now();
                } else if pressured || used.elapsed() >= IDLE {
                    *cache = None;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workers_are_bounded_shared_and_reclaimed_only_if_unused() {
        let parallel = Parallel::default();
        let pool = parallel.acquire(false).unwrap();
        assert!((1..=4).contains(&pool.install(rayon::current_num_threads)));
        let weak = Arc::downgrade(&pool);
        parallel.trim(true);
        assert!(Arc::ptr_eq(&pool, &parallel.acquire(true).unwrap()));
        drop(pool);
        parallel.trim(true);
        assert!(weak.upgrade().is_none());
        let small = parallel.acquire(true).unwrap();
        assert_eq!(small.install(rayon::current_num_threads), 1);
        let weak = Arc::downgrade(&small);
        drop(small);
        parallel.trim(false);
        assert!(weak.upgrade().is_some());
        parallel.0.lock().unwrap().as_mut().unwrap().1 = Instant::now() - IDLE;
        parallel.trim(false);
        assert!(weak.upgrade().is_none());
    }
}
