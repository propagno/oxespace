//! High-precision latency & telemetry percentile calculator (`oxed-runtime`).

use oxed_protocol::LatencyStatsResult;

/// Computes exact `min`, `max`, `mean`, `p50`, `p90`, `p95`, `p99`, and `stddev` over millisecond samples.
pub fn compute_latency_stats(samples: &[f64]) -> LatencyStatsResult {
    let mut clean: Vec<f64> = samples
        .iter()
        .copied()
        .filter(|v| v.is_finite() && *v >= 0.0)
        .collect();

    if clean.is_empty() {
        return LatencyStatsResult {
            count: 0,
            min: 0.0,
            max: 0.0,
            mean: 0.0,
            p50: 0.0,
            p90: 0.0,
            p95: 0.0,
            p99: 0.0,
            stddev: 0.0,
        };
    }

    clean.sort_by(|a, b| a.total_cmp(b));
    let count = clean.len();
    let min = clean[0];
    let max = clean[count - 1];
    let sum: f64 = clean.iter().sum();
    let mean = sum / count as f64;
    let variance = clean
        .iter()
        .map(|v| {
            let d = v - mean;
            d * d
        })
        .sum::<f64>()
        / count as f64;

    LatencyStatsResult {
        count,
        min,
        max,
        mean,
        p50: percentile(&clean, 0.50),
        p90: percentile(&clean, 0.90),
        p95: percentile(&clean, 0.95),
        p99: percentile(&clean, 0.99),
        stddev: variance.sqrt(),
    }
}

fn percentile(sorted: &[f64], q: f64) -> f64 {
    if sorted.len() == 1 {
        return sorted[0];
    }
    let idx = ((sorted.len() - 1) as f64 * q).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_percentiles_and_filters_nan() {
        let stats = compute_latency_stats(&[10.0, 20.0, 30.0, 40.0, 100.0, f64::NAN]);
        assert_eq!(stats.count, 5);
        assert_eq!(stats.min, 10.0);
        assert_eq!(stats.max, 100.0);
        assert_eq!(stats.mean, 40.0);
        assert_eq!(stats.p50, 30.0);
        assert_eq!(stats.p99, 100.0);
        assert!(stats.stddev > 0.0);
    }
}
