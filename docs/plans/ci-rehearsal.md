# Desktop evidence for the 1.6.33 pipeline

Proposal for @propagno review before deployment. Base db846aec4b6c6be69551c0165f989aceff548839, branch perf/ci-reuse-1633. The original detached 585f88d75 checkout had 434 changes and stays untouched.

## Contract and transition

1. Split one Ubuntu 24.04 acceptance build from the four independent suites. The 22.04 build has a different system ABI and belongs to an optional desktop route. Depending on it would couple acceptance to that route. Keep native setup on each runner. Trust only the same run producer output, validate the exact file tree before execution and retain traces by attempt. Partial retries consume the referenced producer attempt or fail closed. Re-run all if it expired.
2. Observe by default. Keep owner dispatch on main, immutable SHA, ordinary push CI and strict publication. Read only Actions metadata from the canonical push. Bind evidence to the exact checkout, version, current upgrade tag, full job policy and original performance outcomes on both systems. Never import artifacts or code across runs. A new attempt can invalidate an earlier read. Check again before approval. Never trust a PR, a cache, a green badge alone or an unrelated status.
3. Enable only after comparing shadow and strict results on full successful pushes, exceptions, missing proof, partial reruns and a failing acceptance shard. The maintainer controls activation. Disable via full mode, then revert the relevant change through a reviewed PR if needed. No permissions, secrets, new external service or changes to callers are required for rollout.

## Risks and tests

Queue delay and transfers may add latency. Measure per OS and critical path separately. API delays, pagination, partial results, cancellations, stale evidence and exceptions require explicit decisions. Test the decision with simulated API pages and adversarial identities, verify bundle tampering and retry behavior, lint workflows and replay the G9 failure. Require four green shards and exactly one desktop route. No publication during evaluation.

## Exact checkout and consumers

| Workflow | Trigger and trust boundary |
| --- | --- |
| ci.yml | For a PR, changes normally uses the event merge SHA and path classification. Push on main uses the event SHA. Dispatch can resolve a different input branch. workflow_call receives the caller's event and resolves its explicit ref. Quick checks records actual HEAD. Build uploads per-OS app-build for brand, native/E2E, performance rechecks, axe, query tests and packaging. Unit shards feed coverage aggregation. CI result checks mandatory and conditional jobs. |
| release.yml | Owner-only main dispatch binds rehearsal_sha. Protected tags independently validate ancestry, release metadata and operator. Only a rehearsal can consume push **test results**. Acceptance runs its own 24.04 build alongside desktop verification in both flows. Package-desktop still requires verify and acceptance and downloads same-run CI output. |
| manual-ops.yml | Scheduled and manual operations include health, acceptance, HML, install-over and performance comparisons with their own refs. Release calls install-over with its candidate payload and prior stable. None is a desktop evidence source. |
| nightly.yml | Scheduled, PR and manual suites include provider checks, acceptance, performance load and Rust qualification. Packaged smoke calls ci.yml at its resolved head with smoke enabled. Neither the caller path nor its event is a main push of ci.yml. |

scripts/release.mjs also dispatches standalone checks. A dispatch with matching HEAD never substitutes for a push. scripts/perf-gate-outcome.mjs classifies known failures for ordinary CI only. scripts/ci/release-guard.mjs remains the tag and payload authority.

## Historical replay and planning estimates

Read-only GitHub jobs for [Push attempt 1](https://github.com/propagno/oxespace/actions/runs/53206545684/attempts/1) and [Rehearse attempt 1](https://github.com/propagno/oxespace/actions/runs/53206555030/attempts/1) at db846aec. Creation times 22:04:21 and 22:04:25 UTC on 2027-01-01. Sum completed minus started for non-skipped jobs, without billing rounding. Wall seconds use creation to last job end. Reruns excluded.

| Measured workload | Linux runner min | Windows runner min | Wall seconds |
| --- | ---: | ---: | ---: |
| Push | 117.38 | 129.92 | 1936 |
| Rehearsal including strict CI | 160.35 | 136.20 | 2162 |
| Strict CI inside rehearsal only | 115.50 | 136.20 | included above |

The first push failed on Linux E2E 3/4. The strict call inside rehearsal passed. [G9 pt-BR line 42](https://github.com/propagno/oxespace/actions/runs/53206555030/job/164765587505) failed after Enter on acceptance 3/4, blocking Pre-tag result. Both runs later turned green. Attempt 2 of the push inherited jobs started before 22:41:33 UTC and does not qualify. This is a negative replay, not an observed cache hit.

Across push plus rehearsal, eight builds (two per CI and four acceptance builds) become five in observe/full and three on equivalent reuse. Full desktop suites go from two to one only on reuse. Acceptance stays at four distinct suites. Historical Build app seconds were 194, 176, 170 and 226. Using their mean as one build saves 574.5 Linux seconds gross. Add a producer setup (historical mean 41.25 s), upload, checkout, job scheduling, hashing and four restores. Comparable Linux CI restores took a few seconds each. Do not count unknown overhead as zero.

For a hypothetical direct pass with those same durations, Linux minutes across both runs change from 277.73 to 268.85 plus overhead in full mode, or 153.35 plus overhead and wait on reuse. Windows changes from 266.12 to 129.92 on reuse. Waiting 32 minutes costs about 32 Linux runner minutes and overlaps acceptance. Wall time is approximately the slower of the push wait and acceptance, plus final verification. With the observed timings that means roughly 32–33 minutes plus overhead versus 36 minutes for rehearsal, **only if** the push succeeds directly and acceptance finishes first. Missing evidence adds discovery and strict CI time. Measure on Actions before using estimates for capacity planning.
