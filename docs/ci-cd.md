# CI/CD overview

How a change gets from a commit to users' machines, how to run the same checks locally, and what to do when a
release goes wrong. The job-by-job reference of the main pipeline is [RELEASE_PIPELINE.md](RELEASE_PIPELINE.md);
this page is the map around it.

OXESpace has no servers. "Deploy" means **release**: a version tag → installers (Windows NSIS, Linux AppImage and
`.deb`) → a GitHub Release → the auto-update feed (`latest.yml`, `latest-linux.yml`, `beta*.yml`) that installed
apps read.

## The flow

A ready PR runs CI with read-only validation, documentation checks, GitHub origin checks, and Android and visual checks selected by impact. CI result rejects stale base commits and missing required jobs. Main runs the integrated suite. The eight workflow definitions include scheduled and optional manual workflows whose activation depends on repository settings.

Only @propagno may promote. See [release preparation, signing and verification](RELEASE_PIPELINE.md) and [ownership](GOVERNANCE.md). The health job in manual-ops measures timing, retries, cache use and missing schedules daily. Investigate red schedules before re-enabling them. Retry infrastructure failures only after preserving the original evidence.

### Native qualification

From Nightly on main, @propagno can dispatch the rust suite with rust_mode set to quick, full or stress.
The read-only job checks Windows x64, Linux x64 and ARM64, and macOS Intel and Apple silicon.
Use full for release qualification and stress to include the PTY stress suite. Download the reports
for the exact commit being reviewed. This manual run does not publish a release or use signing credentials.

### Draft pull requests

A push to a draft runs nothing: CI and axe skip, and `CI result` is skipped. Marking the PR
ready for review starts the full run. **Mark it ready first, then push**, or push again once it is ready. If you push
and run `gh pr ready` at once, GitHub can handle the ready event before the push: the full run then tests the head
from *before* that push, and the new head has only the skipped run. The merge train requires a `CI result` that
tested the head, so it will not take that PR. Since #429, the draft's skip run has a concurrency group of its own and
can no longer cancel the ready run.

### Batches of docs and tests

When the queue's first car changes only docs and tests, the train batches it on its own (`runBatch` in
`scripts/merge-train.mjs`). Batchable files: `docs/**`, Markdown outside `.github/` and the app's code, `tests/**`,
and spec files under `e2e/`. Never `.github/**`, `package*.json`, `scripts/**`, a Playwright or Vitest config,
`electron/`, `src/`, `shared/` or an `android/` folder.

1. **Build.** From a green main, the train takes the first car and up to four more batchable cars in queue order. It
   leaves out drafts, forks, conflicts, changes requested, `fix-main` and `no-batch`. It creates `train/batch-N` at
   main and merges each head into it (commit `merge-train batch N: #<pr> <head sha>`), then dispatches `ci.yml` on
   the branch. A member that conflicts with an earlier one stays out. With fewer than two members, nothing is built.
2. **Wait.** Nothing else moves while a batch is open. The branch is the batch's whole state.
3. **Green.** For each member in order, the train first checks that main is the commit the batch expects: its base,
   then the merge just made. It posts the `CI result` status on the member's exact tested head (description
   `batch train/batch-N`, link to the batch run) and merges that head. main ends with the tested tree.
4. **Anything else ends the batch** and deletes `train/batch-N`.
   - CI red, never started, or past the timeout; main moved; a merge refused: the members left are labelled
     `no-batch` and go one by one. Remove the label to let a PR batch again.
   - A member closed, unlabelled or given a new head: the others go back unlabelled and may batch again.

`MERGE_TRAIN_BATCHES=false` (repository variable) turns batches off. To see what the train would do without changing
anything: `GITHUB_TOKEN=$(gh auth token) GITHUB_REPOSITORY=<owner/name> node scripts/merge-train.mjs --dry-run`.

`scripts/merge-batch.mjs` is the manual fallback, with the same file list. A maintainer runs it with their own `gh`
login: `--dry-run` prints the batch; without it, the script opens a batch PR labelled `na-fila` and takes the members
out of the queue. If that batch fails, close it and relabel its members.

## Before na-fila: `npm run pr:ready`

No PR is labelled `na-fila` without a green `npm run pr:ready` on its exact head. A hook (`.claude/hooks/pr-ready-gate.mjs`) checks for the marker it writes, `.claude/pr-ready/<HEAD sha>.json` in the main checkout.

- **The checks:** lint and typecheck; the gate tests every PR passes (design-lint, fs-allowlist); and the tests related to the change (`scripts/related-tests.mjs`). Vitest runs under Electron's ABI with 2 workers. When the protocol, the design tokens or a `mobile` catalog changes, `tests/android-generated.test.ts` checks that the committed Kotlin matches (`android:generate --check`).
- **Whole suite:** when a change touches every test (`package.json`, the vitest or TypeScript config, the test setup), the PR's CI unit jobs, green on that head, stand for the whole suite. It doesn't fit in local memory. `--full` runs it locally anyway.
- **Changes that need no `node_modules`:**
  - **Images only** (visual baselines under `e2e/visual/__screenshots__/{linux,win32}/`): proven by a green `visual.yml` (`mode=baselines`) run on that exact head, one per platform touched. Dispatch it on the PR branch first. The marker says `evidence: "images"`.
  - **Packages only** (`package.json` / `package-lock.json`, at the root or in `playground/`), or other snapshot images: proven by the PR's CI unit jobs, with no local step. The marker says `evidence: "ci"`.
- **The `pr:ready` commit status:** on green, `pr:ready` also posts a `pr:ready` success status on that exact sha (the evidence kind and its runs), so GitHub and the merge train can see that the head passed. The head must be pushed first; otherwise the marker stays local and `pr:ready` exits 1, saying so. `pr:ready` is **not** a required check in branch protection: the train's batch branches and its update-branch merges never carry it.
- **Clean tree:** the working tree must be clean, since the marker vouches for HEAD. `--dry-run` prints the plan; `--base <ref>` changes the base.

## Running the checks locally

The machine running the team is memory-starved: prefer CI for anything heavy, and run heavy local jobs one at a
time through the team's heavy-run lock, with enough free memory.

| Check | Command | Notes |
|---|---|---|
| Typecheck, lint | `npm run typecheck`, `npm run lint` | Light. |
| Unit and integration with native SQLite | `npm run test:electron [-- <path>]` | Not `npm test`: system Node has a different ABI and DB tests fail for that reason alone ([DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md)). |
| Upgrade rehearsal from an older release | `OXESPACE_UPGRADE_FROM=v1.3.0 npm run test:electron -- tests/integration/upgrade-rehearsal.native.test.ts` | Needs the tags fetched. |
| Linux gate from Windows | `npm run verify:linux` | Docker; heavy. |
| E2E | `npx playwright test <spec>` after `npm run build` | Heavy. Never launch `electron.exe` by hand, and strip `OXESPACE_*` variables from the environment. |
| Android protocol bindings | `npm run android:generate` | Required when `shared/remote/protocol.ts` changes; commit the generated Kotlin. |
| Workflow syntax | `actionlint` | Before pushing a workflow change. |

## Before publishing a release

Follow [the release gates](RELEASE_PIPELINE.md) for stable and beta. Run the read-only policy audit before creating a protected tag.

## When a release goes wrong (runbook)

**There is no downgrade.** The updater never installs a lower version (`allowDowngrade` is off,
`electron/main/updater.ts`), and the database is migrated forward with a verified backup taken first. The fix for a
bad release is always a new, higher version. What you can do at once is stop the bad one from spreading.

How the feed is read (electron-updater 6.8.9, `GitHubProvider`): a stable install asks GitHub for
`/releases/latest`, which ignores drafts and prereleases; a beta install reads the releases feed, which also ignores
drafts. Both then download the `latest*.yml` / `beta*.yml` of that release.

### 1. Stop the spread (minutes)

@propagno freezes promotion, preserves logs and digests, and warns affected users. Quarantine compromised credentials. Do not replace public assets or move a tag. Prepare a higher verified version and publish explicit recovery instructions. If the verified client cannot safely update, direct users to a separately authenticated installer.

Installs that already updated keep the bad version until the fix ships. If they can't wait for the fix (the app
doesn't start, or a feature they depend on is broken), they can go back to the previous release.

#### Going back to the previous release on one machine

**The order matters.** The previous release does **not** warn on a database from a newer version: it leaves the
file untouched, but it opens **empty** ("No workspaces yet"). A person who opens it before restoring thinks their
data is gone, and anything they create before the restore is lost when they do it. So the restore comes **before**
the first start of the old version:

1. Quit OXESpace completely (also from the tray, if it's there).
2. Install the previous version's installer from the Releases page over the current one (Windows: run the `.exe`;
   Linux: install the previous `.deb`, or use the previous AppImage). **Don't open it yet.** Untick "Run OXESpace" at
   the end of the installer.
3. In the user data folder (Windows `%APPDATA%\OXESpace`; Linux `~/.config/oxespace`, lowercase, for both the
   `.deb` and the AppImage; measured on the CI runners), move aside and preserve `oxespace.sqlite3`,
   `oxespace.sqlite3-wal` and `oxespace.sqlite3-shm`, then copy the newest
   `db-backups/oxespace-v<old schema>-*.sqlite3` there as `oxespace.sqlite3`. For 1.3.3 that's
   `oxespace-v77-*.sqlite3`. The upgrade took this backup just before migrating.
4. Open OXESpace: the previous release starts on the data it had before the update.

Preserve a complete offline copy of the profile and rehearse recovery on an isolated copy before replacing any files. Never discard a newer profile just because a previous version cannot open it.

### 2. Fix forward (hours)

1. Fix on a branch, have @propagno merge the reviewed PR, and wait for a completed green `main` run.
2. Release **X.Y.(Z+1)** with the steps above. Preserve the old identity, logs and evidence.
3. In the notes (`docs/releases/X.Y.(Z+1).md`), say what was wrong, who was affected and whether they need to act.

### 3. Afterwards

- Record the incident in the release notes and add the missing check to CI (a packaged-smoke case, an upgrade
  rehearsal case or an E2E spec), so the same failure can't ship twice.
- Watch adoption of the fix through the asset download counts:
  `gh release view vX.Y.Z --json assets --jq '.assets[]|"\(.downloadCount) \(.name)"'`.

## Rolling back a CI or workflow change

Workflow changes are ordinary commits: revert the PR (`git revert -m 1 <merge sha>` on a branch, then a PR). A
revert of a `.github/workflows/**` change is merged by hand, like the change itself.

## Shared checks

CI calls `validation.yml` for Android and visual checks at the resolved SHA. It runs with read-only contents access. Android scheduled notifications and manual visual baseline writes stay in the standalone workflows. GitHub checks permission ceilings even for skipped jobs in reusable workflows.

## Main push and rehearsal

[Rehearsal desktop routing](RELEASE_PIPELINE.md#rehearsal-desktop-routing) describes observe, reuse and full modes. Verify the original Windows and Linux results, exact attempt and four acceptance jobs before tagging. A missing producer artifact requires a complete rerun. The [trust contract and historical comparison](plans/ci-rehearsal.md) explain why regular CI success alone cannot replace strict validation.

## Playwright timing profiles

CI sets OXE_CI_SHARD (1/4 through 4/4) only for the smoke and release acceptance steps. Leave it unset for a full local run. Do not combine it with Playwright --shard. The selector filters whole spec files before module loading. The second shard also runs unmeasured files. Existing ignore rules, retries, trace collection and platform skips still apply.

The profile in e2e/helpers/ci-durations.json stores seconds per spec. Smoke pairs are Linux and Windows respectively. Acceptance runs on Ubuntu 24.04. For the initial profile, use Actions runs 53230721480, 53240000971 and 53240237574 for smoke and 53230721480 and 53240237574 for acceptance. Sum reported durations by owning spec within each run, excluding skips and the separate benchmark suite. Attribute shared maturity-flows and packaged-memory cases to maturity-flows.spec.ts and memory-gate.spec.ts. Use the median of the available runs, rounded to seconds with a minimum weight of one. The planner reserves time for native and coverage checks on shard 1 and benchmarks on shard 4. Update weights through review when timings drift. These estimates never change timeouts or performance budgets.

To validate a change, compare the sorted multiset of Playwright --list entries for the unfiltered suite with the four OXE_CI_SHARD inventories combined. Repeat with playwright.acceptance.config.ts. Confirm all jobs, merged reports, traces on failure and both performance results. Compare the slowest shard, total runner time and queue time separately. For a rollback revert the workflow and selector changes together. Switching rehearsal mode to full still uses balanced shards.

The unit jobs and first smoke shard fetch only the previous stable and v1.3.3 database tags in a single shallow fetch. Both the Node and Electron rehearsals require those snapshots. Electron runs the migration and process-tree tests in one invocation with a single worker.
