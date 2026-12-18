# Release pipeline

@propagno is the only release, merge and recovery authority. Do not authorize another account. A rollout requires the following owner checks before tagging. Existing published versions do not acquire these controls retroactively.

## Owner setup

1. Run `node scripts/ci/repository-policy.mjs` from an authenticated owner session. It uses GET only. Require PRs and current CI result on main including admins, no force push or deletion. Protect refs/tags/v* against update and deletion with no bypass. Limit creation and write access to the owner. Enforce full SHA pins. Leave automated merging disabled.
2. Set tag-only v* deployment rules for windows-signing, android-release and release. Set @propagno as the only reviewer, allow owner self-review and disable administrative bypass. Keep linux-packaging free of credentials. Never store signing material in general repository secrets, logs or caches.
3. Provision a Windows code-signing identity for electron-builder using WIN_CSC_LINK and WIN_CSC_KEY_PASSWORD in windows-signing and set WINDOWS_SIGNER_THUMBPRINT there. Require a valid timestamp and matching publisher on installer and installed executable. Qualify hardware or managed signing separately if the certificate requires it. Missing credentials block every release except the owner-authorized v1.6.24-beta.4 transition. Only two NotSigned binaries qualify on that exact tag, without configured signing credentials or publisher. Upon certificate approval, immediately set WINDOWS_AUTHENTICODE_REQUIRED=true in windows-signing before provisioning credentials. Any nonempty value closes the exception. Check both signatures before promotion. Ed25519 remains mandatory for the update index.
4. Follow [Android key custody](../mobile/android/RELEASING.md). In android-release set ANDROID_SIGNER_SHA256 to the independently recorded approved fingerprint (64 hexadecimal characters).
5. Generate Ed25519 keys in an owner-controlled secure environment. Provision the private PKCS8 PEM exclusively as UPDATE_SIGNING_KEY in release. Commit only the corresponding public SPKI PEM string in the publicKeys array of electron/main/update-trust.json. Review its fingerprint separately. Empty trust blocks publication and keeps clients on manual download.
6. For rotation distribute both public keys under the old signature, then switch signing keys before retiring the old root. Compromise requires independent manual recovery. Track expiry at 60, 30 and 7 days. Signed indexes expire after 60 days. Issue a fresh version rather than changing published bytes.
7. Rehearse recovery with test credentials under the owner's control. Release immutability should be enabled only after rehearsing containment and draft recovery.

## Pre-tag rehearsal

After merging the version and notes, @propagno runs the following from a shell with GitHub CLI access.
Replace FULL_SHA with the 40-character commit returned by the first command after reviewing the candidate.

    gh api repos/propagno/oxespace/commits/main --jq .sha
    gh workflow run release.yml --repo propagno/oxespace --ref main -f rehearsal_sha=FULL_SHA

In Actions, select **Release**, branch **main**, and enter the same SHA. Use either the CLI or the UI once.
A different branch, a missing or stale SHA, or a rehearsal input on a tag fails validation.
Wait for **Pre-tag result** on that exact commit. It requires the same strict CI (no performance
recheck) and all four Linux Playwright acceptance shards as publication. Inspect the failed shard's
test-results artifact for traces. Fix failures through a PR and repeat on the new SHA.

For v1.6.24-beta.4 only, the owner accepted five first-content regressions from [rehearsal 50350828580](https://github.com/propagno/oxespace/actions/runs/50350828580).
The protected Release run records warnings only when both rounds stay within the observed maxima rounded up to whole milliseconds.
Linux caps are 60 ms for cold Agents and Appearance, 52 ms for warm Code and 49 ms for warm Agents. Windows allows 61 ms for cold Agents.
All other failures still block. Normal CI uses the original budgets. Remove the disposition before the next release.

Record the successful run URL and SHA before tagging. Tag only the rehearsed commit. This is an
operator check. Tag runs independently repeat the gates and validate release metadata, packages,
credentials, signatures and uploads. A rehearsal creates no tag and enters no deployment environment.

## Jobs

| Stage | Gate |
|---|---|
| plan | Only owner push of a new protected tag or retry. Verify SHA, main ancestry for both channels, tag history, lock, release notes and version increase. |
| verify and acceptance-release | Full CI with strict performance and Linux acceptance. |
| android-build | Stable only. Unsigned APK and minified emulator smoke without secrets. |
| package-desktop | Reuse same-run builds, verify publisher, fuses, sandbox, packaged smoke, build records and SPDX. |
| install-over | manual-ops with release_payload installs the actual packages over the latest stable and exercises recovery. |
| sign-android | Stable only. Verify certificate, attest and stage signed APK. |
| publish-desktop | Single publisher signs the index, attests, reconciles and verifies the entire private draft, then publishes once. |

## Recommended pattern: release PR → merge to main → publish from main

Start from current main. Run `node scripts/ci/prepare-release.mjs vX.Y.Z vPREVIOUS` with real versions and the previous stable fetched locally. Inspect the plan. Add --write only on a clean release branch. Edit both notes, remove TODO markers, describe compatibility, migration and recovery. Use X.Y.Z or X.Y.Z-beta.N only. Keep minor and patch below 100 for Android.

Open a release PR. @propagno reviews the diff, migration evidence and separation of secrets. After merging require green integrated CI for the exact commit. Repeat the policy audit. Only then create a new version tag on that commit. A tag push or dispatch from a tag starts a real release. For testing, use CI packaged smoke.

Review each protected environment separately against the planned SHA. Confirm the live release matches the signed inventory. If upload times out, rerun only failed jobs of the same run within 24 hours. Matching files are reused. Unknown or divergent bytes block publication. Preserve partial drafts for investigation. After expiry or a changed candidate, prepare a new version. Never move a tag or attach public assets after promotion. Follow [incident response](ci-cd.md#when-a-release-goes-wrong-runbook).

### Run names

Each run says what it is, in the Actions list:

| Run name | Started by |
|---|---|
| `Publish vX.Y.Z` | Protected tag or owner dispatch |
| `Packaged smoke · <branch>` | `ci.yml` Run workflow with **packaged_smoke_only** |
| `Full check · <branch>` | `ci.yml` Run workflow without **packaged_smoke_only** |
| `PR #N · <title>` | A pull request to `main` (`ci.yml`) |
| `Push · main` | A push to `main` (`ci.yml`) |
| `Visual baselines · <platform> · <branch>` | `visual.yml` with `mode=baselines` |
| `Visual regression · <branch>` | `visual.yml` PR or `mode=compare` |

## CI only (no release)

| Trigger | Result |
|---------|--------|
| Push / PR to `main` | verification only (`ci.yml`) |
| `ci.yml` Run workflow (`packaged_smoke_only = false`) | full verification on the selected branch |
| `ci.yml` Run workflow (`packaged_smoke_only = true`) | full verification + installers + installed-app smoke, nothing published |
| Dispatched by the merge train | verification on the PR branch it updated, or on `main` after it merged (see below) |

---

## Merge train

Historical optional mechanism. Leave disabled under the current sole-owner policy.

Nobody merges to `main` by hand. Label a ready PR **`na-fila`** and the **Merge train** workflow
(`.github/workflows/merge-train.yml`, logic in `scripts/merge-train.mjs`) takes it from there, one PR at a
time, oldest labelling first. Each run moves the PR at the head of the queue one step:

| PR state | What the train does |
|----------|---------------------|
| Draft, conflicting, changes requested, or from a fork | Removes the label and says why |
| Behind `main` | Updates the branch (merges `main` into it, with `[skip ci]` in that merge commit), dispatches CI on the new head, then cancels that PR's runs still queued or running on its superseded heads |
| CI on the current head not started or still running | Waits; a later run continues |
| A check on the current head failed | Removes the label, naming the job, its link and the first failing step |
| Green on the current head and 0 commits behind `main` | Merges with a merge commit, pinned to the tested SHA, then serves the next PR |
| Waited more than 60 minutes for CI on one head | Removes the label (`MERGE_TRAIN_TIMEOUT_MINUTES` variable or the dispatch input changes the limit) |

The train keeps one `merge-train:` comment per PR and edits it. Every check run on the head counts except
skipped ones, and a few must have run and passed: the train's own `TRAIN_REQUIRED_CHECKS` (`CI result`, the
summary job of `ci.yml`) plus whatever branch protection requires. Protection only adds names; turning
required checks on in the settings never narrows what the train looks at. A required check that was
skipped counts as not passed.

**Hold while `main` is red.** With the repository variable `MERGE_TRAIN_HOLD_WHEN_MAIN_RED` set to `true`
(off by default), the train merges nothing while none of `main`'s 3 latest completed `ci.yml` runs passed
(pushes and the train's "Full check · main" dispatches; cancelled and skipped runs don't count; runs it
cannot read count as red). The run summary says `held: main red since <sha> (<run>)`, and the waiting cars
get no comment. The one exception is a car labelled **`fix-main`** by @propagno: it goes
first, through the same checks as any car, and the train removes `fix-main` after merging it.

**Release hold.** While any open issue or PR carries the label **`release-hold`** (a release, or a gate being
run on `main`), the train makes no move at all: no merge, branch update, dispatch or batch, `fix-main` included.
The run summary says `held by release-hold: #<n> (<title>)`, and the cars keep their `na-fila` labels, so the
queue goes on in the same order once the label comes off (the 10-minute schedule picks that up). If the label
cannot be read, the train holds as well and reads it again on the next run. Put the label on the release PR or a
tracking issue when the release starts, and take it off when the release is published.

**Batches of docs and tests.** When the car at the head of the queue changes only docs and tests, the train
takes it and up to four more such cars, merges them on `train/batch-N` from `main` and runs CI there once. Green,
it posts `CI result` (description `batch train/batch-N`) on each member's tested head and merges them in order,
each only while `main` is still the commit the batch expects. Anything else ends the batch, and its members go
one by one, labelled `no-batch`. The repository variable `MERGE_TRAIN_BATCHES=false` turns batches off. The file
list and every rule are in [ci-cd.md](ci-cd.md#batches-of-docs-and-tests).

**Batches of code** (user OK on 09/11). When the first car changes code, the train takes it and up to two more cars
that are each **ready** (the latest `pr:ready` status and the latest `CI result` on their own head both passed) and
**independent**: no file in common with an earlier member, at most one member with a file under
`electron/main/db/migrations/` (the order guard, #730), and none that changes `.github/`, since only a person
merges a workflow change. A car that fails a rule stays out with the reason in the run log; the batch is built
from those that pass, and needs two. Its commits end in ` code`, which keeps the kind for the merge-time check
(a member that changes a workflow by then gets no status). Green, the members merge in order, each with its own
merge commit, as above. Red, each member goes back on its own with `no-batch`: the serial train tests it alone, the
one that breaks leaves the queue with its comment, and the others merge.

**GITHUB_TOKEN.** The train uses the workflow's built-in token, and what that token does starts no
usable workflow run: a merge fires no `push` run on `main`, and a branch update's `pull_request` runs only
wait for an approval nobody gives (they end `action_required` with no jobs, because the approval gate comes
before any job's `if:`). So the train makes its branch update a merge commit whose message carries
`[skip ci]`, which keeps GitHub from creating those `push`/`pull_request` runs at all, and it dispatches
`ci.yml` itself, on the updated branch (with `android.yml` when
it had run on the PR; the axe scan is a job of `ci.yml` since 09/11) and on `main` after each merge. `[skip ci]` never touches a dispatched run, and it
only applies while that merge commit is the PR's head: a person's next push runs CI as usual. A run that
ended `action_required` or with every job skipped never stands for CI on a head.

**Behind only by docs.** A green car is not updated again when every commit `main` gained since the car's
merge base (GitHub's compare, each commit's own files plus the net diff, renames' old paths included) only
adds or edits docs-only paths: `docs/**`, `.claude/**` or `*.md`, outside `src/`, `electron/`, `shared/`,
`tests/` and `e2e/`, and not a doc that a test or a CI gate reads. Those read docs are listed once in
`scripts/merge-train.mjs` (`TEST_READ_DOCS`: `README.md`, `SECURITY.md`, `THIRD_PARTY_NOTICES.md` and every
Markdown file under `docs/` except `docs/plans/` and `docs/audits/`, because `tests/unit/docs-links.test.ts` checks their links),
and a unit test greps `tests/` and `e2e/` for doc paths and fails when a read one is missing. A removal or a
rename, more than 20 commits, or a list GitHub cuts short always means an update. The merge still pins the
CI-tested head, so `main` gets exactly the tested tree plus those docs.

**Superseded runs.** Right after an update, the train cancels the runs that only hold runner slots: runs of
its dispatchable workflows, from this repository, on that PR's branch, still queued or running, on exactly
the head the train replaced, not tied to another PR, and started either by the PR (`pull_request`) or by the
train's own dispatch. It never cancels a run on the current head or a later push, on `main`, of another PR, a
person's manual dispatch (Full check, Packaged smoke, publish), a push or tag run, or any other workflow.

When a head has no runs at all (an author's own `[skip ci]`), the train dispatches both workflows (`ci.yml`,
`android.yml`), and an `Android` run on the head gates the merge
like CI. The update itself is check-then-act (read the head, then merge `main`
into the branch by name); a push in that window only gets `main` merged on top of it, which changes the head
and sends it through CI again, so this is accepted while batches are of size 1. The same token may not push a
change to `.github/workflows`: when GitHub refuses a merge (or a branch update) for that, the PR leaves the
queue with that cause and the coordinator merges it.

**Trust boundary.** Only a label added by @propagno with write, maintain or admin access counts. The train
checks both the login and the role and otherwise removes the label. It counts only GitHub Actions check runs and this
repository's own `push`, `pull_request` and `workflow_dispatch` runs on the head, and it only trusts its own
`github-actions[bot]` comment, whose state marker it validates. Still, the CI it dispatches runs the PR
branch's own scripts, so a PR could make its CI pass by changing them. The real gate is branch protection
on `main` (required reviews and required checks, with no bypass for Actions): the train never merges what
protection would refuse, and it adds protection's required checks to its own as soon as there are any.

---

## Prereleases

Use a semver prerelease version/tag such as `vX.Y.Z-beta.1`. The builder
produces a channel-specific updater manifest (`beta.yml`) instead of replacing
the stable `latest.yml` feed. The published GitHub Release is marked
prerelease.

Who receives a beta: an install with **Settings › Updates › Receive beta
versions** on. A pre-release install starts with it on. Turning it off
never downgrades: the app keeps its version until a newer stable release is
out (`allowDowngrade` stays off). Installs from before this switch existed
(1.3.3 and earlier) get their first beta from the Releases page.

## Published release payload

Every release contains:

| Asset | Platform | Purpose |
|---|---|---|
| `OXESpace-X.Y.Z-x64.exe` | Windows | NSIS installer |
| `OXESpace-X.Y.Z-x64.exe.blockmap` | Windows | Differential updates |
| `latest.yml` (stable) or `<channel>.yml` | Windows | Updater manifest |
| `OXESpace-X.Y.Z-x64.AppImage` | Linux | Portable package, self-updating |
| `OXESpace-X.Y.Z-amd64.deb` | Ubuntu / Debian | Package-manager install |
| `latest-linux.yml` (stable) or `<channel>-linux.yml` | Linux | Updater manifest |
| `sbom-windows-x64.spdx.json`, `sbom-linux-x64.spdx.json` | both | Production-dependency SBOMs |
| SHA256SUMS.txt | both | SHA-256 of packages, feeds, build records and inventories |
| build-{linux,windows}-x64.json | desktop | Locks, toolchain, SHA and run |
| APK, APK.sha256 and sbom-android.spdx.json | stable only | Signed companion and inventory |
| update-index.json and update-index.json.sig | all | Signed sizes and hashes for every preceding asset |

Consumers can compare `SHA256SUMS.txt` before installation. The installers and
`SHA256SUMS.txt` also carry a GitHub build-provenance attestation, a signed
statement that the file was built by this repository's `Release`
workflow. To check a download:

```sh
gh attestation verify OXESpace-X.Y.Z-x64.exe --repo propagno/oxespace
```

Legacy versions may be unsigned. This pipeline requires Windows publisher verification and both release notes. The English notes form the release body.

## Promoting a beta line to stable

1. **Decide the version.** Drop the prerelease suffix: `0.16.0-beta.N` → `0.16.0`.
   The pipeline derives the channel from the version, so `0.16.0` publishes
   `latest.yml` / `latest-linux.yml` and a non-prerelease GitHub Release.
2. **Write `docs/releases/0.16.0.md`** — what is new since the last stable, the
   upgrade note (database migrations are forward-only; a verified backup is taken
   first) and known limitations.
3. **Run the readiness checklist** in
   [the stable-readiness study](audits/2026-10-11-stable-readiness.md).
4. **Release** with the recommended pattern above (commit → merge to `main` → push the tag
   `vX.Y.Z` on that commit), approve the run's deployment, then confirm the green run and the live release.

What users see:

- A **beta** install can receive a newer verified stable release. The updater
  looks for `beta.yml` first and falls back to `latest.yml` when the release has
  no beta manifest (verified in `electron-updater` 6.8.9, `GitHubProvider`).
- A **stable** install never receives pre-releases.
- The `.deb` does not self-update; its users install the new package.

## Upgrade rehearsal

Every CI run (Windows and Linux) runs `tests/integration/upgrade-rehearsal.native.test.ts` under the Electron
runtime. It reads the previous stable release's `electron/main/db` from the latest stable tag resolved by CI, lets that code
create a real database, fills it with user data, and upgrades it with the current build. It checks that every
value survived, that integrity and foreign keys hold, that exactly one verified backup of the old version was
taken, and that reopening takes no second one. It then rehearses the way back: the old release must refuse the
upgraded file without changing it (a database from a newer version is never downgraded), and restoring the
backup from `db-backups/` must give the old release a database it opens with all its data, which the current
build can upgrade again. The latest schema version is read from `LATEST_DB_VERSION`, never hardcoded.

CI resolves the stable tag automatically. To rehearse another release
locally: `OXESPACE_UPGRADE_FROM=v1.3.0 npm run test:electron -- tests/integration/upgrade-rehearsal.native.test.ts`.
CI sets `OXESPACE_REQUIRE_UPGRADE_TAG=1`, so a missing tag fails the job instead of skipping the test.

## Guarantee that the release shipped

The **release** job fails the workflow unless all of the following hold after
`gh release edit --draft=false`:

1. `gh release view` succeeds for the tag.
2. `isDraft` is `false`.
3. `isPrerelease` matches the version channel.
4. Required assets are present on the live release.

If publish is incomplete, the workflow is red — there is no silent draft-only
success path.

## Notes

- All 8 canonical workflows are governed by `tests/unit/workflow-governance.test.ts` and `.github/CODEOWNERS`.
- Reusable setup/build/packaging steps live in `.github/actions/{setup-oxespace,build-oxespace,package-electron,setup-android}`.
