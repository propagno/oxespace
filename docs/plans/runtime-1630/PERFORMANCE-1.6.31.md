# OxeChat performance follow-up for 1.6.31

## Scope

Windows x64, 30 December 2026. Base `5a8cd428bda0ccdbab4a80bdc02c35fcd924242a`, Electron 44.12.2, Intel i7-11370H (8 logical processors), approximately 16 GiB RAM. The installed application was monitored passively. The changes were tested in an isolated worktree with local dependencies copied from a worktree with the same Git lockfile blob and checked with verify:native (ABI 149).

The installed version's five-minute journal recorded maxima of 6,893 ms for input blocking in a long Chat frame, 4,086 ms for main loop delay, 2,534 ms for thread commands and 6,277 ms for resource usage across nine windows. For example, the window ending 09:29 had a 5,253 ms resource call and only 235 ms maximum loop delay. These are independent maxima from concurrent workloads. Their timing and cause cannot be inferred from the window alone.

## Reproduction

Run the following in PowerShell in a disposable worktree with Electron dependencies installed.

```powershell
$env:OXE_COMMAND_BENCH='1'
node scripts/test-electron.mjs tests/thread-commands.test.ts --maxWorkers=1 --reporter=verbose
```

For a comparison with the base, copy just the opt-in benchmark case into the original suite. It supplies a synthetic Antigravity session with 512 distinct commands, empty skill directories and no policy files. No CLI, network or model call. The clock covers service.list including local IO and sorting. Five warmups followed by 30 samples per run, nearest-rank percentiles. The baseline and candidate ran sequentially on the same computer with other projects active.

| Warm list | p50 ms | p95 ms |
| --- | ---: | ---: |
| Base | 53.281 | 65.186 |
| Candidate | 1.217 | 3.513 |
| Candidate in combined run | 0.675 | 1.571 |

The policy store checks three paths synchronously on each load, even when the parsed policy is cached. The fixture previously loaded the layers 512 times. The new path loads them once per synchronous enumeration and still evaluates each name. Session commands, local and native skills after IO, and managed MCP launch candidates use separate, lazy snapshots. Nothing is reused between requests, projects or the later dispatch. This does not measure cold provider probes, the app's overall response time or savings from running fewer MCP servers.

## Behavior and regression coverage

- Two Git tests failed on the original hook. A late answer restored the old branch after invalidation, and an unchanged 10-second poll re-rendered a subscriber. Check entry identity before publishing, retain the latest freshness timestamp and notify only on changes to branch, detached status, SHA or error. Explicit refresh stays available.
- The existing opt-in background queue now recognizes explicit local TypeScript no-emit checks with a project file. It still excludes shell chains, watchers, reviewed actions and thread-scoped jobs. Direct commands spawned by provider CLIs are outside the queue. No system-wide concurrency limit or automatic termination is introduced.
- The local journal records `main:sync:<channel>` for synchronous prefixes of at least 16 ms. This excludes continuations after the handler returns a promise. `ipc:all` still counts the original request once.
- Long frames can include `renderer:slow-script:<view>` (longest reported script), `renderer:forced-layout:<view>` (sum across reported scripts), and `renderer:style-tail:<view>` (style/layout start to frame end). These durations overlap. Missing fields do not imply zero work. No URLs, function names or source text are recorded.
- `resources:prepare`, `resources:rpc` or `resources:rpc-failed`, and `resources:account` track actual samples shared by callers. The RPC interval includes scheduling and resuming on the main loop. Without a daemon no RPC measurement is emitted.

## Validation

- Native modules verified. Both TypeScript projects passed in sequence after a guarded first attempt stopped under concurrent memory pressure. The retry of the application compiler observed at least 2,481,836 KiB free. Production build completed with at least 1,567,832 KiB observed free. Free memory sampled periodically, so these are sample minima. The guard terminated only the test compiler on the first attempt.
- Renderer entry 283/299 kB and boot 1,135/1,600 kB. Bundle and worker verification passed. Full lint including MCP checks and file sizes reported 0 errors and 323 warnings. No baseline changes.
- Electron tests with one worker. Initial combined run 137 passed, one optional Git benchmark skipped. Additional provider and MCP run 76 passed, four optional cases skipped. Reproduction of these two targeted runs follows.
- Playwright with temporary profiles and one worker passed five cases in 33.5 seconds. Chat controls in dark PT-BR and light en-US, compact and comfortable, plus the Git panel. The Chat controls use fixtures. The full test suite, installer, real provider inference and non-Windows platforms were not exercised.

```powershell
$env:OXE_COMMAND_BENCH='1'
node scripts/test-electron.mjs tests/unit/oxe-background-polls-renderer.test.tsx tests/unit/build-admission.test.ts tests/integration/background-build-queue.test.ts tests/unit/resource-history.test.ts tests/unit/thread-managed-mcp.test.ts tests/integration/thread-runtime-hardening.test.ts tests/unit/catalog-probes.test.ts tests/thread-commands.test.ts tests/policy.test.ts tests/perf-journal-window.test.ts tests/unit/perf-journal.test.ts tests/unit/ipc-sender-guard.test.ts tests/unit/diagnostics/resource-monitor.test.ts tests/unit/diagnostics/resource-monitor-scoped.test.ts tests/unit/diagnostics/resource-sample.test.ts tests/unit/resource-headroom.test.tsx tests/ui/resource-input.test.tsx tests/ui/resource-peak.test.tsx tests/unit/oxe-git-ipc-latency.test.ts tests/unit/pane-branch-polling.test.ts --maxWorkers=1 --reporter=verbose
node scripts/test-electron.mjs tests/unit/lazy-mcp.test.ts tests/unit/claude-mcp-profile.test.ts tests/thread-mcp.test.ts tests/thread-mcp-native.test.ts tests/integration/thread-mcp-budget.test.ts tests/unit/thread-catalog-warm.test.ts tests/unit/thread-stream-replay.test.ts tests/unit/thread-concurrent-replay.test.ts tests/thread-models.test.ts tests/integration/thread-idle-suspend.test.ts --maxWorkers=1
node node_modules/@playwright/test/cli.js test e2e/chat-refinement.spec.ts e2e/polish/pp-05-8.spec.ts --workers=1
```

### Opt-in validation

All five optional cases passed separately, bringing the targeted total to 218 tests in 30 files, plus the five Playwright cases.

```powershell
$env:OXE_STREAM_REPLAY='1'
$env:OXESPACE_THREAD_SMOKE='1'
$env:OXE_MCP_REAL_IDLE='1'
$env:OXE_BENCH_CHANGED_COUNT='1'
node scripts/test-electron.mjs tests/unit/thread-concurrent-replay.test.ts tests/thread-mcp-native.test.ts tests/unit/lazy-mcp.test.ts tests/unit/oxe-git-ipc-latency.test.ts --maxWorkers=1 --reporter=verbose -t 'ordered live|installed Codex discovers|real idle interval|four simultaneous cold'
```

The installed Codex CLI discovered a controlled MCP bridge in a temporary home without inference. A managed, stateless test server was retired after 300.19 s despite discovery polling and resumed once in 68.30 ms. The lazy strategy stays opt-in. No sessions or accounts were pooled.

Four simultaneous cold Git count calls across 90 pairs measured 246.872 vs 141.353 ms at p50 and 398.332 vs 239.204 ms at p95 with existing request sharing. This exercises a pre-existing feature separately from the branch hook fixes.

Synthetic 30 Hz per conversation through ThreadDeltaStream. Latency runs from enqueue to the live callback. The test verifies exact UTF-16 content and order for both live and storage callbacks in memory. It excludes database IO, IPC, model inference, rendering and GPU. RSS is sampled in the test process.

| Conversations | Seconds | Fragments | p50 ms | p95 ms | p99 ms | Peak RSS bytes |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 180 | 27000 | 30.402 | 39.943 | 59.447 | 72011776 |
| 10 | 300 | 90000 | 30.228 | 43.850 | 72.839 | 72704000 |

The longer replay logged a negative timeout of approximately 0.005 ms in the generator. Using one clock reading for the delay removed the warning in two 10-second reruns with OXE_REPLAY_SECONDS=10 (1500 and 3000 fragments). The long runs preceded that test-only adjustment. Production streaming code was unchanged.

### Catalog samples

Sorted milliseconds, rounded to four decimals. Each row excludes the five warmups.

- Base (ms) 33.6043, 35.5007, 37.6546, 39.5255, 39.8586, 43.7479, 44.5359, 45.5125, 46.8575, 48.2946, 50.7187, 52.2513, 52.2598, 52.4324, 53.2810, 53.6890, 53.8335, 55.6797, 57.4338, 57.7136, 58.4139, 58.4549, 58.7503, 59.6891, 60.2553, 62.8279, 62.9066, 63.5412, 65.1861, 67.0270
- Candidate (ms) 0.7214, 0.8248, 0.8555, 0.9088, 0.9434, 0.9441, 0.9698, 0.9712, 0.9781, 1.0100, 1.1484, 1.1569, 1.1578, 1.2156, 1.2170, 1.2372, 1.2525, 1.3385, 1.5775, 1.6607, 1.6766, 1.7170, 1.8921, 1.9177, 1.9243, 2.2271, 2.8297, 3.3982, 3.5128, 4.7080
- Combined (ms) 0.4437, 0.4567, 0.4804, 0.4898, 0.5106, 0.5208, 0.5273, 0.5324, 0.5842, 0.5995, 0.6050, 0.6127, 0.6197, 0.6229, 0.6755, 0.6819, 0.7005, 0.7028, 0.7756, 0.7842, 0.7879, 0.8009, 0.8151, 0.9299, 1.1261, 1.2188, 1.2809, 1.3128, 1.5711, 1.9676

## Integrated Windows measurements on the first candidate

The following runs include the catalog, Git hook, queue and journal changes. They precede the follow-up to the first policy read. The machine was shared with unrelated workloads. All E2E tests used one worker and disposable projects.

### Rendering and real provider

The production bundles ran under the Electron test entry. A synthetic provider produced 25 chunks per turn over real IPC, with one warmup and 20 measured turns. Visible text was sampled at requestAnimationFrame. This is a proxy for presentation. The test passed draft editing, content order and final text checks.

| Interval | Samples | p50 ms | p95 ms | Max ms |
| --- | ---: | ---: | ---: | ---: |
| Enter to visible user message | 20 | 15.1 | 24.4 | 30.8 |
| Enter to first response frame | 20 | 79.1 | 103.6 | 117.8 |
| IPC marker to frame | 400 | 20.5 | 26.9 | 34.4 |
| Typing during streaming | 20 | 13.3 | 22.2 | 25.4 |

The signed-in Codex CLI (0.177.1, gpt-6.3-astra) completed four turns in a disposable, read-only project with 300 synthetic sibling files. The sidebar, activity indicator, output markers and recall checks passed. This small sample measures one account, one cold start and three reused turns.

| Turn | User visible ms | Runtime to send ms | Send to first provider delta ms | IPC to first frame ms | Enter to first frame ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Short reply | 32 | 2469.6 | 11339.5 | 26 | 13892 |
| Table | 22 | 159.4 | 3539.1 | 26 | 3748 |
| Code blocks | 30 | 178.1 | 5838.7 | 31 | 6083 |
| Recall | 32 | 141.1 | 5309.0 | 19 | 5497 |

First turn prerequisites took 897.7 ms after persistence. The account check joined an in-flight probe (810.9 ms). The Git read overlapped it (882.5 ms). The remaining connection took 1554.9 ms. Adapter setup included a 684.7 ms handshake and 913 ms session request. These intervals overlap. Provider wait includes transport. No account checks were bypassed.

### Packaged app

Built unsigned Windows x64 with electron-builder --dir --publish never using local Electron and four byte-verified native files from installed 1.6.31. Native verification, five fuses and ASAR integrity passed. Two initial history launches timed out because the shipped binary disallows the inspector. Each subsequent Playwright copy followed .github/actions/package-electron and passed scripts/check-fuses.mjs --test-copy-of (one byte changed). The installation remained untouched.

* Earlier history passed in en-US and pt-BR with 13,262 hidden events. Home, mouse and Enter loaded 50 events at a time and kept anchor displacement below 5 px.
* Two 6,000-event histories, 600 checkpoint files and four real terminals passed the Windows memory gate. After scrolling, Electron private memory was 483.1 MiB (limit 680), including 174.4 MiB main (270) and 154.4 MiB renderer (200). The four hidden WebGL surfaces were released. This excludes external provider trees. A second run with CPU sampling also passed at 507.2 MiB. Its two exits took 2582 and 2803 ms, above 2000 ms. The observer affects timing and these are still open outliers.
* Paired startup used fresh, isolated profiles and alternated order. Pair 1 was discarded and repeated as a whole because the installed control still reported five agent processes after the settling period. Its Codex probe reported process-stop at ~697 ms and process-exit at 15390 ms. The process-exit journal entry uses the Node close event and may include pipe drain. There is no proof of an orphan.

| Pair | Installed interactive ms | Candidate interactive ms | Installed private resident MiB | Candidate private resident MiB |
| --- | ---: | ---: | ---: | ---: |
| 1 retry | 1164 | 1367 | 246.2 | 251.2 |
| 2 | 1290 | 1204 | 242.6 | 245.4 |
| 3 | 1255 | 1326 | 244.3 | 248.3 |
| 4 | 1333 | 1420 | 248.6 | 248.0 |
| 5 | 1219 | 1706 | 247.3 | 247.9 |
| Median | 1255 | 1367 | 246.2 | 248.0 |

Six processes in every settled sample. No demonstrated reduction in startup or idle memory. One candidate launch missed 1500 ms. Startup under 1500 ms is still unqualified.

## Follow-up implementation for first policy reads

The diagnostic journal observed a synchronous workspace:create interval of 418 ms with a maximum main loop delay of 409 ms. An opt-in OXESPACE_TRACE_STALLS run observed 745 ms and 759 ms respectively. The sampled stack shared by 42 samples led through policy resolution, committedText and execGitSync. The temporary project was nested below another Git checkout. This accounts for one reproducible delay. The earlier multi-second freezes remain unconfirmed.

Workspace creation through IPC and approved MCP, plus Chat project registration and relinking, now warm first-seen project references before writing. A single bounded async safe Git tree query checks the two file names. Existing blobs use the HEAD-aware prefetch path. No working tree changes are made by the lookup. It neither approves policy nor supplies a decision. A committed deny still applies if the working file was deleted. Failed speculative lookups leave the regular synchronous check available. Workspace creation revalidates the directory after the await. Worktree primary references and cases without a verifiable HEAD stamp can still use synchronous Git.

Two new tests reproduced two blocking Git calls each on the previous implementation. With the update both cases invoked zero synchronous Git calls. Additional tests cover a changed HEAD between warm-up and registration, and failure of the tree lookup.

### Paired policy microbenchmark

Run with the Electron test runtime in PowerShell.

```powershell
$env:OXE_POLICY_BENCH='1'
node scripts/test-electron.mjs tests/integration/policy-first-sight.test.ts -t 'measures the first policy read' --maxWorkers=1 --reporter=verbose
```

One warmup pair, then ten alternating pairs in fresh nested directories of a temporary repository without policy files. Same SQLite gate, distinct roots, nearest-rank percentiles. Total includes asynchronous warm-up where applicable. Read covers the final synchronous firstPolicyRead call only. This excludes other synchronous setup and does not measure all event loop blocking.

| Interval | Base p50 / p95 ms | Updated p50 / p95 ms |
| --- | ---: | ---: |
| Total | 108.96 / 131.42 | 57.06 / 71.63 |
| Synchronous firstPolicyRead | 108.96 / 131.42 | 1.21 / 2.55 |

The component result depends on Git, disk and host load. With ten pairs the p95 is the maximum. No conclusion about Chat first-token latency follows from this result.

### Integrated checks after the follow-up

The first run under concurrent load had three 5 s timeouts. Targeted reruns showed variable durations in Git-heavy setup. The combined repeat at the original limits passed 117 cases in 6 suites in 105.30 s. The benchmark above passed separately. The remaining test is Unix-only (unreadable directory). No timeout or baseline changed.

```powershell
node scripts/test-electron.mjs tests/integration/policy-first-sight.test.ts tests/integration/policy-change-gate.test.ts tests/integration/workspace-root.test.ts tests/integration/workspace.ipc.test.ts tests/integration/mcp-app-manage-tools.test.ts tests/integration/thread-projects.test.ts --maxWorkers=1
```

The memory guard stopped one main bundle build under load. Rebuilding the main production target with the same electron-vite config and a 1152 MiB Node heap limit passed. The prior unchanged renderer and preload were retained. Bundle limits, worker checks and the Windows package checks passed again. The three tests below passed on the new inspection copy. The memory scenario reported 492.8 MiB private after scrolling, including main 172.2 MiB, renderer 168.3 MiB, GPU 140.4 MiB and utility 11.9 MiB. Hidden WebGL panes returned to zero. The trace showed one slow close at 1323 ms (1280 ms to child exit). This is not a 16-shell shutdown qualification.

```powershell
# Point OXESPACE_PACKAGED_EXECUTABLE at the CI inspection copy only.
$env:OXESPACE_DISABLE_AUTO_UPDATE='1'
$env:OXESPACE_PERF_GATE='1'
$env:OXESPACE_QUIT_TRACE='1'
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts e2e/memory-footprint.spec.ts e2e/perf/thread-earlier.spec.ts --workers=1
```

Workspace creation in that test took 724 ms end to end. Its initial synchronous prefix stayed below the journal's 16 ms reporting threshold. The journal does not time synchronous work after an await separately. The maximum loop delay in the setup process was 344 ms. The main test process still showed 897 ms loop delay, 837 ms in synchronous oxe-agents:list and 2478 ms for resources:rpc, with only 1 ms each for sample preparation and accounting. The latter includes scheduling time. These maxima need independent attribution. Comparison across runs is confounded by load.

The package is unsigned. No installer, update, multi-OS run or prolonged stability qualification was performed. The paired startup and real provider tests above were on the first candidate only. Revert the policy warm-up changes as a unit across the shared command, MCP caller, thread registration, policy services and regression tests. There is no data migration.

### Final paired startup and queue

A second comparison used the rebuilt package and the same installed control. Pair 1 was again repeated in full. This time the **candidate** still reported five agent processes after settling. Its Codex probe recorded process-stop after 816 ms and process-exit after 16,336 ms. Neither initial failed pair contributes to medians. Repeating the pair does not clear the stability issue.

| Pair | Installed interactive ms | Candidate interactive ms | Installed private resident MiB | Candidate private resident MiB |
| --- | ---: | ---: | ---: | ---: |
| 1 retry | 1429 | 1352 | 250.1 | 249.6 |
| 2 | 2048 | 1463 | 246.2 | 249.1 |
| 3 | 1551 | 1921 | 245.2 | 248.7 |
| 4 | 1575 | 1530 | 249.0 | 251.3 |
| 5 | 1437 | 1468 | 251.4 | 249.5 |
| Median | 1551 | 1468 | 249.0 | 249.5 |

Six processes per settled observation. Three of five candidate launches were under 1500 ms. The two comparisons went in opposite directions and were taken under different host load. There is no consistent startup improvement or meaningful idle memory reduction. The installed control took 3453 ms to exit in pair 3 and the candidate took 2953 ms in pair 2. A Windows package with this variability is not qualified for promotion by these results.

The rebuilt Electron entry with a signed-in Codex CLI also passed two queued prompts in a disposable project. The first prompt was visible after 45 ms. Local runtime to send took 2713 ms, provider wait 8627.5 ms, first IPC to frame 26 ms. Both turns completed once, with the queue empty and the sidebar and activity assertions passing.

```powershell
# Use two isolated copies checked by scripts/check-fuses.mjs --test-copy-of.
# Set OXE_RESOURCE_CONTROL and OXE_RESOURCE_CANDIDATE to the respective executables.
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts e2e/perf/resource-pairs.spec.ts --workers=1
# Real account, consumes quota. Run separately from the timing comparison.
$env:OXE_CHAT_LIVE='codex'
$env:OXE_CHAT_QUEUE='1'
node node_modules/@playwright/test/cli.js test e2e/oxechat-codex-live.spec.ts -g 'live codex conversation' --workers=1
```

Set OXE_PROBE_DRAIN=1 for a separate process diagnostic in resource-pairs. It observes up to eight Codex or Claude children per application from subscription onward and reports only provider and timings relative to spawn. No arguments, paths or stream content are captured. All five extra pairs passed. Of 30 observed probes, all reported exit, close, stdout and stderr close. The 10 Codex processes exited in 574–956 ms and the 20 Claude processes in 88–1021 ms. Exit to close was 0–1 ms in this run. The delayed case did not reproduce with the probe enabled. These data cannot distinguish process lifetime from inherited pipe lifetime in the earlier outliers.

Application and E2E typechecks, targeted ESLint, verify:mcp, size checks and git diff --check passed after the follow-up. The earlier full lint and the initial 218 tests were not repeated in their entirety.

## Follow-up

Compare matched workloads on a dedicated host with a new profile, a reopened profile and a long active conversation. Separate first use, steady state and concurrent external builds. Confirm lossless recovery, review the interval distributions and use the existing opt-in stall sampler for unresolved main-loop stalls. No evidence yet that the installed multi-second stalls have been eliminated. Revert the affected source and tests together if needed. No schema, Rust daemon protocol, permission or installer change.

## Catalog, process channels and daemon attribution

Subsequent changes on the same base. The packaged results above predate this section.

The renderer's catalog IPC used to finish every read synchronously. A disposable worker reduced cold stalls but discarded the stamp cache on every call. In a preliminary Node 22.22.2 experiment an eight-agent warm scan then took 283–514 ms instead of 2–6 ms. The selected implementation reuses the service and its cache. It coalesces overlapping IPC reads, yields before discovery and after a 4 ms budget between agents, and restarts a changed scan up to twice. Continuous edits can return a retryable read error. Synchronous service and MCP consumers retain the original contract. Directory enumeration, a single agent read and sorting can still exceed the budget.

The Electron test uses 8 synthetic agents with 4 skills each, one warm-up pair and six alternating pairs per condition. Cold means the service cache was cleared, with no attempt to evict OS pages. The probe measures the largest interval between start, 5 ms timer callbacks and completion. These measurements include scheduling noise on a shared Windows host.

| Metric in ms | Synchronous median | Sliced median | Sliced range |
| --- | ---: | ---: | ---: |
| Cold maximum callback gap | 138 | 21.5 | 20–34 |
| Cold total | 138 | 144 | 137–201 |
| Warm total | 2.5 | 2 | 2–4 |

Cold gap pairs in ms were 152/21, 143/22, 133/20, 127/20, 129/30 and 216/34. Every comparison asserted identical results. This is a component test. It cannot establish the change in the previously observed 837 ms production outlier.

```powershell
$env:OXE_CATALOG_BENCH='1'
$env:OXE_CATALOG_COLD='0'
node scripts/test-electron.mjs tests/unit/oxe-agents-reader.test.ts --maxWorkers=1 --silent=false
$env:OXE_CATALOG_COLD='1'
node scripts/test-electron.mjs tests/unit/oxe-agents-reader.test.ts --maxWorkers=1 --silent=false
```

The runtime retains the existing process-exit record on stream close. Optional stopToExitMs and exitToCloseMs use monotonic Node event times. Missing events leave fields absent. A live child that never closes still needs independent observation. The regression fixture waits for the grandchild itself to write on inherited stdout after Job Object registration. The installed control binary passed in a temporary daemon with no production client attached. No change to termination authority or process selection.

Rust getResourceUsage adds optional timings in microseconds for queue, preparation including lock acquisition and memory pressure, inventory, and cleanup plus enrichment. Main converts valid intervals to milliseconds and reports the remaining RPC duration separately. That residual includes framing, transport, serialization and scheduling. Compare intervals on the same sample, never subtract independent journal maxima. New Main still accepts older replies. No PID or path is added. The idle comparison prints parent-observed exit and harness duration separately when OXESPACE_QUIT_TRACE=1. Use the native window test for OS exit time.

```powershell
# Point OXESPACE_RUST_PTY_DAEMON at the newly built executable.
$env:OXESPACE_REQUIRE_RUST_DAEMON='1'
$env:OXE_RESOURCE_BENCH='1'
node scripts/test-electron.mjs tests/integration/agent-guard.test.ts --maxWorkers=1 --silent=false
```

Rollback the catalog service, reader, handler and corresponding tests together. Revert the protocol and Rust producers together. Older clients can ignore the new reply field. No profile migration or new persistent worker.

### Windows qualification with the new daemon

The Rust release build used 1.88.0, one job, offline locked dependencies and a local cache of external dependencies from a worktree with identical Cargo.lock. All workspace crates were rebuilt. Memory pressure interrupted earlier compilations. The successful final invocation observed a minimum of 1,861,452 KiB free. No other user's processes were stopped.

The daemon integration suite passed three tests, including the real tracked descendant and an isolated resource RPC series. One warm-up, then 12 samples 250 ms apart with the test runner as the sole requested root. RPC times in ms were 44.8, 78.7, 46.0, 48.6, 72.5, 49.2, 65.4, 84.8, 60.6, 44.4, 42.8 and 47.5.

| Stage | Median ms | Max ms |
| --- | ---: | ---: |
| Entire RPC | 48.934 | 84.799 |
| Daemon queue | 0.026 | 0.664 |
| Preparation | 0.007 | 0.030 |
| System inventory and grouping | 48.383 | 84.280 |
| Cleanup and enrichment | 0.028 | 0.039 |
| Outside those spans | 0.461 | 0.576 |

The inventory refreshes the system process table before projecting the requested roots. This isolates most of the measured cost on this workload. It does not explain the previous 2478 ms outlier in a busy app. Do not extrapolate to multiple providers.

The packaged candidate uses the new production Main and Rust daemon plus the previous unchanged renderer and preload. Verified the daemon binary hash, embedded ASAR header and five fuses. A disposable copy with the inspect fuse enabled prepared the synthetic profiles. The native window test ran the unmodified unsigned package without a debugger, with the existing 2000 ms deadline.

| Run | Roles observed | Elapsed ms | Daemon reply ms | Accepted to sequence end ms | JS exit to Browser exit ms | Left of 17 | Result |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | Default | 630 | 286 | 338 | 236 | 0 | Pass |
| 2 | Default | 4998 | 425 | 473 | unavailable | 0 | Fail |
| 3 | Default | 2343 | 610 | 656 | 1567 | 0 | Fail |
| 4 | Graphics included | 599 | 304 | 348 | 205 | 0 | Pass |
| 5 | Graphics included | 519 | 263 | 297 | 177 | 0 | Pass |

All five confirmed daemon detachment and code 0. The wall and monotonic clocks diverged by 28 ms in run 2, exceeding the 25 ms cutoff for process correlations. The failure is retained. In run 3 the PTY owner exited 1565 ms before the Browser. Additional role tracing in runs 4 and 5 found 75 and 64 ms from GPU exit to Browser exit, but neither reproduced the failure. The Playwright setup closes were separate, including 3919 and 9112 ms. The Windows deadline remains a release blocker.

```powershell
# Matching inspection copy in OXESPACE_PACKAGED_EXECUTABLE, original in OXE_QUIT_NATIVE_EXECUTABLE.
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts e2e/quit-many-shells.spec.ts --workers=1 -g 'Windows window close with 16'
# Repeat with OXE_QUIT_ROLES=1 for process-specific timings.
```

### Additional paired startup observations

The resource-pairs procedure above ran on matching inspection copies, OXE_PROBE_DRAIN=1 and OXESPACE_QUIT_TRACE=1, with alternating order and no retries. Six processes settled in every profile.

| Pair | Installed interactive ms | Candidate interactive ms | Installed private resident MiB | Candidate private resident MiB | Installed idle exit ms | Candidate idle exit ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 1701 | 1305 | 245.8 | 249.2 | 469 | 386 |
| 2 | 1222 | 1234 | 244.3 | 250.8 | 427 | 412 |
| 3 | 1221 | 1251 | 247.3 | 246.7 | 364 | 392 |
| 4 | 1246 | 1236 | 238.7 | 248.4 | 402 | 367 |
| 5 | 1205 | 1184 | 251.8 | 247.2 | 396 | 385 |
| Median | 1222 | 1236 | 245.8 | 248.4 | 402 | 386 |

All five candidate observations met the 1500 ms target. This small series does not demonstrate faster startup or lower memory. Idle exit uses parent-observed time without a workspace and is not interchangeable with native close under load. Across both builds the ten observed Codex probes exited within 498–728 ms and twenty Claude probes within 67–700 ms. Exit to stream close was 0–1 ms. The previous long tail did not recur. These were startup probes, not live conversations.

### Checks for this follow-up

Electron unit regression run, nine files, 60 passed and one opt-in catalog benchmark skipped. The same benchmark ran separately in both modes. The three private daemon tests passed. App and E2E TypeScript projects, targeted ESLint, Rust formatting of the modified files, production Main build, bundle verification with the rebuilt daemon, git diff whitespace checks, unsigned directory packaging and inspection-copy checks passed. The file size script ran during development. The final catalog service is 999 lines against a 1000 line limit. Do not update the baseline.

Five paired startup tests passed. Three native window tests passed and two failed the unchanged deadline. Do not promote on this evidence. Capture another slow run with role tracing and synchronized clocks, then compare with the installed build under similar load. Continue observing the long-lived provider case and resource RPCs on a busy profile. Full lint, full Electron and E2E suites, cargo test, signed installer, real provider turns, non-Windows and extended stability qualification were not rerun for this follow-up. No installation, publication or upstream changes.

## R4 — Active conversations at close and timeout diagnostics

The renderer used to request the entire conversation catalog before filtering active turns. Main loaded and sorted idle metadata, looked up turn status and handoff ancestry and returned fields the prompt never used. The optional thread:running-for-close handler uses the existing SQLite status index for running and approval, applies the existing title and ordering rules and sends only IDs and titles. Older bridges retain the list fallback. Guard timing, unsaved work and human confirmation behavior stay unchanged. There is no schema migration.

### Component measurement

Windows x64, Electron test runner, in-memory SQLite, 6,000 synthetic minimal rows, two active, no turns. One warm-up pair and 12 alternating measured pairs. The timer covers synchronous history reads and projection. UTF-8 JSON sizes are proxies measured separately, outside the timer. These figures exclude IPC, rendering and the rest of shutdown.

| Read | Median ms | Maximum ms | JSON bytes |
| --- | ---: | ---: | ---: |
| Full catalog | 8.6660 | 11.760 | 1,173,792 |
| Active titles | 0.0689 | 0.5275 | 59 |

Reproduce from the worktree with the Electron ABI available.

```powershell
$env:OXE_QUIT_CATALOG_BENCH='1'
node scripts/test-electron.mjs tests/integration/thread-history.test.ts --maxWorkers=1 --silent=false
```

### Native window close

The first installed vs R3 sequence produced installed 1007 ms, R3 838 ms, R3 759 ms and a failed installed run at the 20 s observation timeout. No final timing or daemon acknowledgment survived that timeout. The affected phase is unknown. Preserve it as a failure outside the completed series.

The Windows observer now records elapsed time and the last recognized phase before failing on timeout. Optional role tracing adds cumulative CPU deltas on the original process handles. GPU process CPU is distinct from device utilization. Exit code, daemon receipt, process count, cleanup and the 2000 ms threshold still apply. The test uses fresh isolated profiles. Inspection copies prepare the restored workspace. The native close measurement launches the corresponding unmodified package. The control executable, ASAR and daemon matched the installed 1.6.31 copy.

With role tracing enabled, three complete pairs ran in AB, BA, AB order before changing the catalog read. A was the installed copy. B was R3. All six exited with code zero, daemon acknowledgment and zero survivors among the 16 shells and daemon.

| Pair | Installed ms | R3 ms | Installed after JS ms | R3 after JS ms |
| --- | ---: | ---: | ---: | ---: |
| 1 | 562 | 822 | 190 | 401 |
| 2 | 847 | 597 | 333 | 193 |
| 3 | 501 | 555 | 150 | 200 |
| Median | 562 | 597 | 190 | 200 |

This small series provides no evidence of a shutdown speedup. The component change affects work before JS exit. It cannot explain the earlier stalls after JS exit.

### Verification and remaining work

A test for identical pin state and update timestamp initially failed because the status index returned approvals first. Ordering retrieved rows by rowid before the same stable sort as the full catalog preserves this tie. The table above uses the final query. The six targeted suites passed 175 tests including the benchmark. React emitted act warnings in dialog tests. The E2E TypeScript project, targeted ESLint, MCP verification, file size and whitespace checks passed. The application compiler reported no diagnostics for the 27 changed application files in a focused check. The full application typecheck was interrupted under memory pressure.

A local Playwright smoke test used real preload and Main in a temporary profile. The native mock returned null, so the test ran with OXESPACE_E2E_MOCK_NATIVE=0 and isolated provider homes. It verified an empty active list. A stand-in active turn supplied by the IPC handler then exercised the independently compiled closeGuard module in Electron, including title, Escape and proceed. This component probe used the prior renderer shell. The repository test path for a full build is e2e/close-guard-canary.spec.ts.

The concurrent Windows workloads repeatedly exhausted the available build headroom. A monitor stopped only the test process below 1,450,000 KiB available. The attempts to build the production renderer did not finish. The final rowid tie adjustment passed the Electron SQLite tests after the component probe. Rebuilding Main after this adjustment was interrupted during chunk rendering. Treat out/main as incomplete. Rebuild all targets together before packaging. The prior renderer output must not be distributed as R4. No R4 packaged result, signed installer, live provider run, full suites, other OS or soak result is claimed. Keep the release blocked pending qualification.

On an isolated Windows runner with the matching ABI and daemon, repeat the checks below. After the production build, use the packaging and inspection-copy procedure above and repeat the native test with role tracing, 16 restored shells and alternating order. Keep every timeout and inspect lastPhase, daemon, left, JS exit, role times and clockGapMs. Reject clock correlations on drift. Confirm the prompt behavior and the unchanged 2000 ms budget independently.

```powershell
npm run typecheck
npm run build
npm run verify:bundle
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts e2e/close-guard-canary.spec.ts --workers=1
```

Rollback the renderer read to the previous thread.list filter before removing the optional channel. Keep the observer for comparison. No user data conversion is needed.
