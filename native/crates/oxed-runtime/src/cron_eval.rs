//! Deterministic 5-field Cron expression parser & next-occurrence calculator (UTC epoch ms).

use oxed_protocol::CronEvalResult;

fn parse_field(expr: &str, min: u32, max: u32) -> Result<Vec<bool>, String> {
    let mut allowed = vec![false; (max + 1) as usize];
    for part in expr.split(',') {
        let part = part.trim();
        if part.is_empty() {
            return Err(format!("Empty cron field segment in '{expr}'"));
        }
        let (range_str, step) = if let Some((l, r)) = part.split_once('/') {
            let s: u32 = r
                .parse()
                .map_err(|_| format!("Invalid cron step '{r}'"))?;
            if s == 0 {
                return Err("Cron step must be > 0".into());
            }
            (l, s)
        } else {
            (part, 1)
        };

        let (start, end) = if range_str == "*" {
            (min, max)
        } else if let Some((a, b)) = range_str.split_once('-') {
            let a: u32 = a.parse().map_err(|_| format!("Invalid cron value '{a}'"))?;
            let b: u32 = b.parse().map_err(|_| format!("Invalid cron value '{b}'"))?;
            (a, b)
        } else {
            let v: u32 = range_str
                .parse()
                .map_err(|_| format!("Invalid cron value '{range_str}'"))?;
            (v, if part.contains('/') { max } else { v })
        };

        if start < min || end > max || start > end {
            return Err(format!(
                "Cron range {start}-{end} out of bounds [{min}..={max}]"
            ));
        }
        let mut cur = start;
        while cur <= end {
            allowed[cur as usize] = true;
            cur = cur.saturating_add(step);
        }
    }
    if !allowed.iter().any(|&b| b) {
        return Err(format!("Cron field '{expr}' matches no values"));
    }
    Ok(allowed)
}

fn is_leap(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap(year) {
                29
            } else {
                28
            }
        }
        _ => 30,
    }
}

/// Converts civil UTC timestamp (minutes since 1970-01-01 00:00) into (year, month 1..12, day 1..31, hour 0..23, minute 0..59, dow 0=Sun..6=Sat).
fn civil_from_epoch_minutes(total_mins: i64) -> (i32, u32, u32, u32, u32, u32) {
    let total_days = total_mins.div_euclid(1440);
    let mins_in_day = total_mins.rem_euclid(1440) as u32;
    let hour = mins_in_day / 60;
    let minute = mins_in_day % 60;
    // 1970-01-01 was Thursday (4)
    let dow = (total_days + 4).rem_euclid(7) as u32;

    // Howard Hinnant's civil_from_days algorithm
    let z = total_days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = (y + if m <= 2 { 1 } else { 0 }) as i32;
    (year, m, d, hour, minute, dow)
}

/// Validates a 5-field cron expression (`min hour dom month dow`) and computes up to `count` next UTC run timestamps (ms).
pub fn evaluate_cron(expression: &str, from_ms: u64, count: usize) -> CronEvalResult {
    let parts: Vec<&str> = expression.split_whitespace().collect();
    if parts.len() != 5 {
        return CronEvalResult {
            valid: false,
            next_runs_ms: Vec::new(),
            error: Some(format!(
                "Expected 5 cron fields (min hour dom month dow), got {}",
                parts.len()
            )),
        };
    }

    let mins = match parse_field(parts[0], 0, 59) {
        Ok(v) => v,
        Err(e) => {
            return CronEvalResult {
                valid: false,
                next_runs_ms: Vec::new(),
                error: Some(e),
            }
        }
    };
    let hours = match parse_field(parts[1], 0, 23) {
        Ok(v) => v,
        Err(e) => {
            return CronEvalResult {
                valid: false,
                next_runs_ms: Vec::new(),
                error: Some(e),
            }
        }
    };
    let doms = match parse_field(parts[2], 1, 31) {
        Ok(v) => v,
        Err(e) => {
            return CronEvalResult {
                valid: false,
                next_runs_ms: Vec::new(),
                error: Some(e),
            }
        }
    };
    let months = match parse_field(parts[3], 1, 12) {
        Ok(v) => v,
        Err(e) => {
            return CronEvalResult {
                valid: false,
                next_runs_ms: Vec::new(),
                error: Some(e),
            }
        }
    };
    let mut dows = match parse_field(parts[4], 0, 7) {
        Ok(v) => v,
        Err(e) => {
            return CronEvalResult {
                valid: false,
                next_runs_ms: Vec::new(),
                error: Some(e),
            }
        }
    };
    if dows.get(7).copied().unwrap_or(false) {
        dows[0] = true;
    }

    let target = count.min(20);
    let mut next_runs_ms = Vec::with_capacity(target);
    let mut cur_min = (from_ms / 60_000) as i64 + 1;
    // Cap scan to 2 years of minutes (~1.05M iterations max, < 2ms in Rust)
    let limit_min = cur_min + 2 * 366 * 1440;

    while next_runs_ms.len() < target && cur_min <= limit_min {
        let (year, month, day, hour, minute, dow) = civil_from_epoch_minutes(cur_min);
        if !months[month as usize] {
            let skip_days = (days_in_month(year, month) - day + 1) as i64;
            cur_min += skip_days * 1440 - (hour as i64 * 60 + minute as i64);
            continue;
        }
        if !doms[day as usize] || !dows[dow as usize] {
            cur_min += 1440 - (hour as i64 * 60 + minute as i64);
            continue;
        }
        if !hours[hour as usize] {
            cur_min += 60 - minute as i64;
            continue;
        }
        if mins[minute as usize] {
            next_runs_ms.push((cur_min as u64) * 60_000);
        }
        cur_min += 1;
    }

    CronEvalResult {
        valid: true,
        next_runs_ms,
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_next_runs_for_every_5_minutes() {
        // 2026-01-01T00:00:00Z = 1767225600000 ms
        let base = 1_767_225_600_000u64;
        let res = evaluate_cron("*/5 * * * *", base, 3);
        assert!(res.valid);
        assert_eq!(res.next_runs_ms.len(), 3);
        assert_eq!(res.next_runs_ms[0], base + 5 * 60_000);
        assert_eq!(res.next_runs_ms[1], base + 10 * 60_000);
        assert_eq!(res.next_runs_ms[2], base + 15 * 60_000);
    }

    #[test]
    fn rejects_invalid_cron_expressions() {
        assert!(!evaluate_cron("invalid cron", 0, 1).valid);
        assert!(!evaluate_cron("99 * * * *", 0, 1).valid);
        assert!(!evaluate_cron("*/0 * * * *", 0, 1).valid);
    }
}
