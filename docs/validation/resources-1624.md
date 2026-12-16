# Resource management qualification

Reference v1.6.23 (bf38152be). Local Windows x64 worktree, Node 22.22.2, production Electron renderer, debug Rust daemon. No release artifacts were published.

## Scope and rollback

| Wave | Runtime and behavior | Rollback / remaining limit |
| --- | --- | --- |
| A, C | Acceptance launches register a disposable profile and one active lease. On exit or launch failure the harness authenticates the existing local daemon, checks PID and protocol and waits for exit. Duplicate releases share the same promise. | Only applies to realProfile and launchReal. The runner must survive. Revert the acceptance helper together with its tests. Never reap a user terminal by PID alone. |
| B | Windows enriches the filtered process list with private working set and private commit. RSS remains the historical series. Counters missing on any member suppress the corresponding aggregate. A group missing its root is labelled only on complete samples. | Optional fields allow older daemons and clients. Other OSes retain resident totals. A missing root alone does not establish abandonment. |
| D | McpManager shares starts, cancels pending starts and avoids replacing a live runtime on a health check. Its existing 15 minute idle policy stays in force. | CLI-owned MCP servers retain their provider lifecycle. Revert the two MCP service files together. |
| E | An idle sweep verifies the exact adapter before detaching. Startup, requests, background work, session grants and queues retain their protections. | No changes to persisted settings. Revert the idle host and orchestrator together. |
| F | Hidden renderers suspend presentation timers and refresh on return. Provider events and approvals keep flowing. | Revert visibleInterval and its three callers together. |
| G | Below the smaller of 10% available RAM and 1.5 GiB, the scheduler admits one new job at a time, checkpoint status uses one root worker and idle history can expire on the next sweep. Running jobs continue. | User concurrency settings are preserved. Normal capacity returns on the next tick or queue drain. Remove the lowHeadroom injection to roll back scheduler admission. External commands remain under their own resource policies. |
| H | Ordered contiguous chunks with no unresolved gaps bypass range merging. Offsets remain UTF-16. Gaps and overlaps retain the merge path. | Revert the fast path independently. No changes to the wire schema or persistence intervals. |
| I | scripts/qualify-chat-runtime.ps1 includes a resources stage and a real Electron memory panel check. | No CI permissions or release workflow changes. |

## Evidence

* 133 daemon tests passed, one ignored opt-in history benchmark. 175 Electron runtime checks passed in 24 files with one worker. Provider fixtures use real adapters and synthetic transports for Claude, Codex and Antigravity.
* Ten single-shell cycles and ten 16-shell cycles verified all shell and daemon PIDs exited. Scoped private memory was asserted before disconnect. Existing reconnection and simultaneous shutdown tests passed.
* Real Electron acceptance checked en-US and pt-BR at 1280 and 900 pixels, dark and light respectively per locale, keyboard entry and Escape. Forced exit used only the disposable Electron child. No daemon from this worktree remained after the run.
* One-minute idle probe with one workspace and no active conversation. After 10 seconds of warm-up, 29 nonpartial samples over 58 seconds showed eight PIDs, 0.33% median CPU, 1.15% p95 CPU, 311.37 MiB median private resident, 501.90 MiB median private commit, 715.82 MiB median summed resident. Not a leak test or comparison with the earlier active workload.
* Component replay on 50,000 contiguous indexed fragments across 16 IDs, 5 warm-ups per variant and 30 alternating pairs. Median 14.86 to 2.06 ms, p95 20.85 to 6.65 ms. Concurrent compilation limits generalization. No end-to-end latency or memory savings inferred.

A second one-minute run (29 samples) also measured eight processes and 1.15% p95 CPU, with 308.70 MiB median private resident. The final four Playwright cases passed. Playwright reported close durations up to 10.68 s during the repeat, including Electron and automation overhead. Do not treat cleanup success as proof of rapid shutdown. The full lint run had 324 warnings and zero errors. Typecheck, native ABI 149 verification, production build and bundle budgets passed.

## Reproduction

Run from a Windows worktree with Electron dependencies and a current daemon build. Use an isolated temporary directory. The qualification script continues through the subsequent stages. For a focused run use the following commands.

```powershell
$env:OXESPACE_RUST_PTY_DAEMON = (Resolve-Path native/target/debug/oxe-pty-daemon.exe).Path
$env:OXESPACE_REQUIRE_RUST_DAEMON = '1'
$env:OXE_VERIFY_PRIVATE_MEMORY = '1'
$env:OXE_PTY_CYCLES = '10'
foreach ($size in '0','1') {
  $env:OXE_BENCH_QUIT_16 = $size
  node_modules/.bin/vitest.cmd run tests/integration/disposable-pty.test.ts --maxWorkers=1
  if ($LASTEXITCODE) { throw 'Failed PTY cycle' }
}
npm.cmd run build
if ($LASTEXITCODE) { throw 'Failed build' }
$env:OXE_RESOURCE_SOAK_MINUTES = '1'
node_modules/.bin/playwright.cmd test --config playwright.acceptance.config.ts resource-memory.spec.ts --workers=1 --retries=0
```

An optional 480 minute run writes aggregate samples to idle.jsonl. Inspect sustained private memory growth, active process counts and CPU percentiles across repeated equivalent runs. Still outstanding are the prolonged run, live provider comparison, packaged upgrade, and cross-platform release qualification. The full two-crate formatting check reports pre-existing differences outside the modified files. All changed Rust sources passed rustfmt individually.

## Competitive qualification, Windows, 2026-12-15

The first 480-minute attempt stopped after 35 samples when Playwright lost the target. No root cause established. Preserve dist/qual/soak* for diagnosis. The instrumented two-minute control collected 59 frames and exited with code 0. It checks monotonic sample timestamps, wall-clock coverage and gaps over 30 seconds. The test records lifecycle events separately from resource samples. Reproduce with a production build and release daemon using pwsh -File scripts/qualify-resource-idle.ps1 -Minutes 480. Each run creates separate output, temporary storage and status under dist/qual. A collected status still requires review of CPU, memory trend and lifecycle. Run idle alone without inference or other benchmarks.

The 22:47 replacement run uses dist/qual/idle-20261215-224715-18220-status.json. Check status, lifecycle.jsonl, idle.jsonl and runner PID before starting another run. A missing process with running status means interrupted. Do not combine partial runs.

Live-load instrumentation polls independently of conversation reads. Run node scripts/summarize-resource-load.mjs dist/qual/monitor2.log on the captured Playwright log. Two real, read-only Codex conversations completed in 14.595 seconds. Of 23 polls, 8 snapshots were distinct (the monitor caches for 1.5 s). One was warming. Five of the remaining seven had complete private counters. The missing groups were agents. The highest observed private total was 1200.25 MiB, with incomplete coverage. The 33 PID frame contained 27 agent-tree processes, 4 app processes, 1 daemon and 1 other. Agent descendants can include provider-managed tools. Do not infer a leak, cross-provider behavior or a comparable peak from this run. Repeat 1/2/4/8 with an external observer and measure retained processes after completion before changing lifecycle policy.

## Follow-up qualification on perf/resources-1624

The 23:14 foreground run (idle-20261215-231425-68716) stopped after 138 readings. Two window close events preceded webContents destruction and Playwright teardown, followed by a normal Electron exit. The initiating actor is unknown. This run used the earlier build and included overlapping checks. It does not qualify a new build or establish an idle baseline. The runner now locks the worktree, marks every minute in the log, and records window events. The optional -Minimized switch measures a separate Windows background workload. Check lifecycle.jsonl for restoration and do not mix modes.

* Waves 1 and 9. The report groups private counters by frame, distinguishing app and daemon, agent descendants, separately attributed MCP and remaining processes. Discard warming and partial frames. Do not infer zero provider-managed MCP activity from the absence of separate MCP roots. Two Node tests passed.
* Waves 2 and 4. Shutdown now drains disposals already detached by the idle sweep. Existing MCP startup sharing remains scoped to managed services. No provider-owned MCP pooling.
* Wave 3. Reapplying identical Claude settings after success preserves the existing conversation transport. The adapter still replaces it on settings changes, failure or cancellation. The implementation was reviewed in the delegated worktree and applied locally. No cross-thread transport sharing.
* Wave 5. First-turn instruction labels skip reading rule bodies and preserve the first eight labels in provider order. Full inventories retain scope parsing. No end-to-end latency claim.
* Waves 6 and 7. The live stream skips speculative native calls for a burst with no mergeable neighbors. Hidden presentation timers remain suspended. No renderer budget claim.
* Wave 8. Late native signals retain failure details and the reconnect deadline. No automatic resend of provider work.
* Focused Electron rounds passed 45, 25 and 63 checks respectively with overlapping suites. Logs in dist/qual/waves-current.log, waves-58.log and waves-36.log. Typecheck, scoped ESLint and file-size gate passed. Cross-platform, sustained foreground, live multi-provider and competitive certification remain open.

## Windows qualification checkpoint, 2026-12-16

Local changes on bf38152be (package 1.6.23). The 1624 suffix identifies a candidate. These runs use the release daemon with SHA256 0041F65634FD05BC075F9E0220515C2F3755F1005F5A365255D7209FEA5D8840. The hidden soak started before the native window visibility bridge, MCP probe sharing and instruction summary changes. The validation worktree contains those changes. Concurrent builds confound idle memory comparisons.

* In the build worktree use Python 3 with psutil and PowerShell 7. Run `python -B scripts/watch-resource-idle.py --minutes 480` once. Use the emitted JSON path as the argument of `python -B scripts/audit-resource-idle.py <watch.json> --follow`. The separate audit recomputes checkpoint p95 and verifies time gaps, sample totals, missing private counters, completion, exit status and tracked processes. Run `python -B scripts/test-resource-audit.py` for synthetic regressions.
* One cumulative run checks 5, 30, 120 and 480 minutes. Missing private counters remain a failure even if all CPU checkpoints pass. Sample 1797391351491 lacks both counters. The surrounding process counts are 8, 9 and 8. The original journal cannot identify the missing process. Future runs log the affected group and PID list locally, without command lines.
* With a second isolated worktree, provision the same native binaries, Electron dependencies, Rust offline cache and matching toolchain. Run `python -B scripts/qualify-overnight.py --hours 7`. Append `--live` only with explicit quota authorization. Logs and stage results are in dist/validation-*. Pass the watcher and queue JSON paths to `scripts/qualification-report.py` for the local Markdown view. A missing stage has no result.
* Component replay uses OXE_STREAM_REPLAY=1 with `node scripts/test-electron.mjs --maxWorkers=1 tests/unit/thread-concurrent-replay.test.ts`. At 30 fragments per second per thread, 5 threads over 180 s delivered 27,000 fragments (p95 31.70 ms, p99 32.87 ms). Ten over 300 s delivered 90,000 (p95 31.72 ms, p99 33.40 ms). Exact UTF-16 offsets and content matched both callbacks. One run per size, TypeScript path, no inference, storage writes, IPC or paint. Raw output in dist/qual/replay-5-10.log.

## Follow-up to the Windows checkpoint

* The earlier 480 minute job stopped at 11,547 seconds of coverage (5,422 samples, 150 without private counters). The application sampler reported less than 900 MiB available. Playwright failed, Electron exited normally during teardown and the external monitor found no tracked children remaining. This is a failed run. Checkpoints at five, thirty and 120 minutes passed CPU and temporal checks.
* Windows Job membership remains independent evidence. Previously the fallback traversal accepted a child with start time 0 even if its reported parent had a later start time. This made a stale row a trusted seed for scoping. Both traversals now use the same chronology check. Missing private counters on included members still invalidate the aggregate. This corrects attribution, not process termination.
* Real daemon differential on Windows x64, 5 serial runs per release binary, 60 short-lived cmd.exe children per run, no warm-up exclusions. The baseline had 104 incomplete resource frames across 236 observations. The candidate 0F769D25FA19D6D0BEA892C267B852D001E3B71CB5D2D8EFB6C92090E19EF6AD had 0 across 244. Use OXE_BENCH_RESOURCE_CHURN=1 and OXESPACE_REQUIRE_RUST_DAEMON=1 with OXESPACE_RUST_PTY_DAEMON pointing to the exact binary. Run tests/integration/native-attribution.test.ts with the Electron runner and one worker. No performance ranking is implied by unequal sample counts.
* Five interleaved checkpoint microbenchmarks (60 measured operations per variant per run) had median p95 values of 1.614 ms TypeScript, 4.297 ms via RPC and 0.597 ms via Node-API for the normal 32-file dataset. On the small fixture the values were 0.012, 0.320 and 0.096 ms. Keep adaptive activation experimental. Logs in dist/qual/overnight-chat-native*.log.
* Before the native attribution change, the production Electron build passed the 20-run synthetic stream test after one warm-up. The p95 was 16.2 ms for local echo, 82.9 ms to first visible content and 27.2 ms per IPC item to visible frame (400 items). Frame gaps reached 71 ms. The probe does not include a provider.
* Live synthetic Codex prompts succeeded for 1, 2 and 4 concurrent conversations before the fix. The 8-way preflight blocked due to available memory. On the corrected daemon, two separate 4-way runs returned all eight expected answers. The first warm-up frame of each run lacked private counters. All 5 and 8 subsequent usable frames were complete. Observed private peaks were 1092 and 1181 MiB and peak PID counts 64 and 67. The second run recorded 3.34–4.79 s to request dispatch and 9.36–10.63 s from dispatch to first delta. The latter includes transport. Only the selected thread had live renderer observations. No missing latency is zero. Small samples, concurrent workloads and non-equivalent environments preclude external ranking.
* The corrected daemon started a separate 360 minute job. The external observer lost Windows file replacement access while the Electron journal continued. Reattach to an existing runner with `python -B scripts/watch-resource-idle.py --resume <original-monitor-pid>` in its worktree. The supervisor verifies the runner PID, creation time, working directory and arguments and never relaunches the test on resume. The audit flags the observation gap separately from application coverage. Keep original logs. For full regression use `python -B scripts/qualify-overnight.py --regression --split-build` in a separate worktree with native binaries provisioned. The options build each target in its own heap and isolate the test profile.

## Windows x64 closeout, 2026-12-16

The 480-minute attempt with the earlier binary ended after 11,547 seconds at the host free-memory guard (900 MiB). This is an incomplete run. Do not combine it with the next run.

The corrected daemon completed the 360-minute workload. The independent audit of watch-76536 found 10,493 samples, both private counters present in every sample, maximum sampling gap 14.526 s, median/p95 private working set 258.3/267.8 MiB, median/p95 CPU 0.19/0.58% and median/p95/peak 8/8/15 PIDs. Exit code 0, no tracked survivors. The external supervisor lost 2,523 seconds of coverage after Windows denied a status file replacement. Application sampling continued. The audit correctly rejected full qualification. Concurrent work and later Claude fork, Git ceiling and Changes panel fixes preclude using this as an exclusive final-build soak.

The status writer now retries briefly and propagates persistent failures. Ten temporary-file sharing conflicts recovered on Windows. The regression set covers actual reader contention, persistent denial, stale samples and interrupted supervision. Use the JSON audit's accepted field for qualification, not the collector's state alone.

Final production renderer, one warm-up then 50 simulated conversations. Enter to local echo p95 25.5 ms, Enter to first rendered content p95 68.7 ms, IPC to item frame p95/p99 25.1/29.4 ms (1,000 items), maximum frame gap 69.7 ms. This measures local delivery. Provider response times are separate.

Production build, bundle verification, MCP checks, type checks and daemon Clippy passed. Playwright passed 253 with 65 skipped. Last complete Electron run passed 11,866 with one WebPreview failure, 106 skipped and one todo. The test now waits for the intended URL before sending the event. Five focused reruns passed. Final scoped tests passed 275 with three skipped. Three independent acceptance cases passed including forced exit with a disposable PTY.

Before promotion run the entire Electron suite again, then a dedicated 480-minute run on the exact candidate, followed by platform and packaged application checks. Keep the previous matched application and daemon as rollback. Do not infer sustained stability, private memory savings or a competitive ranking from these results.
