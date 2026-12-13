//! In-process checkpoint counts. Only owned strings cross into the libuv worker.
#[path = "../../crates/oxed-git/src/checkpoint.rs"]
mod checkpoint;

use napi::{bindgen_prelude::AsyncTask, Env, Error, Result, Task};
use napi_derive::napi;

#[napi(object)]
pub struct Images {
    pub before: String,
    pub after: String,
}

#[napi(object)]
pub struct Counts {
    pub additions: u32,
    pub deletions: u32,
}

pub struct CountTask(Vec<Images>);

// Discard whole equal lines before allocating the Myers line arrays. Only
// slice at LF boundaries, even if a byte mismatch occurs inside a codepoint.
fn changed_lines<'a>(a: &'a str, b: &'a str) -> (&'a str, &'a str) {
    let common = a.bytes().zip(b.bytes()).take_while(|(x, y)| x == y).count();
    let start = a.as_bytes()[..common]
        .iter()
        .rposition(|&c| c == b'\n')
        .map_or(0, |i| i + 1);
    let (a, b) = (&a[start..], &b[start..]);
    let suffix = a
        .bytes()
        .rev()
        .zip(b.bytes().rev())
        .take_while(|(x, y)| x == y)
        .count();
    let trim = a.as_bytes()[a.len() - suffix..]
        .iter()
        .position(|&c| c == b'\n')
        .map_or(0, |i| suffix - i);
    (&a[..a.len() - trim], &b[..b.len() - trim])
}

impl Task for CountTask {
    type Output = Vec<Option<Counts>>;
    type JsValue = Self::Output;

    fn compute(&mut self) -> Result<Self::Output> {
        std::panic::catch_unwind(|| {
            let mut budget = checkpoint::CountBudget::default();
            self.0
                .iter()
                .map(|pair| {
                    let (before, after) = changed_lines(&pair.before, &pair.after);
                    let counts = budget.count(before, after).map_err(Error::from_reason)?;
                    Ok(counts.map(|(added, removed)| Counts {
                        additions: added as u32,
                        deletions: removed as u32,
                    }))
                })
                .collect()
        })
        .map_err(|_| Error::from_reason("checkpoint task failed"))?
    }

    fn resolve(&mut self, _: Env, output: Self::Output) -> Result<Self::JsValue> {
        Ok(output)
    }
}

#[napi]
pub fn checkpoint_counts(files: Vec<Images>) -> Result<AsyncTask<CountTask>> {
    if files.len() > 64
        || files
            .iter()
            .map(|f| f.before.len() + f.after.len())
            .sum::<usize>()
            > 2 * 1024 * 1024
    {
        return Err(Error::from_reason("checkpoint batch too large"));
    }
    Ok(AsyncTask::new(CountTask(files)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trimming_preserves_edits() {
        let mut budget = checkpoint::CountBudget::default();
        for a in [
            "", "é", "ê", "🚀", "x\r\n", "\n", "a\nb", "x\na\nb", "a\nb\n", "a\n\nb",
        ] {
            for b in [
                "", "ê", "🚁", "x\n", "\n", "a", "a\nb", "a\nx\nb", "a\nb\n", "\na\nb",
            ] {
                let (left, right) = changed_lines(a, b);
                assert_eq!(
                    budget.count(a, b),
                    budget.count(left, right),
                    "{a:?} / {b:?}"
                );
            }
        }
    }
}
