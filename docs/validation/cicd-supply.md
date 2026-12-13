# Supply chain checks for the release operator

Only @propagno may accept a waiver, approve release or change the trust policy. This page describes checks in the working tree. It does not grant permissions.

## Advisory policy

Run `npm ci --ignore-scripts` with Node 22 followed by `npm run notices:check`, `npm run security:audit`, `npm run security:audit:tools`, `npm run security:audit:bundled` and `node --test scripts/ci/supply.test.mjs`. Use a disposable runner with no signing credentials. The checks cover separate scopes. The tool audit checks high and critical findings, while runtime and compiled dependencies use the moderate threshold. Unavailable or malformed reports must fail the check.

On 12 December 2026, GitHub reported 17 high and five medium development alerts. The high findings were in tar. The medium queue includes tar, minimatch, glob and vite. npm reported 21 high advisory IDs on tar, plus aggregate high findings on its parents. The sources have different coverage and groupings. Do not add the counts together. Review any new advisory as soon as it appears. No alert was dismissed remotely.

The previous blanket tar exception was narrowed to exact high advisory IDs in scripts/ci/tool-advisories.mjs, tar 7.5.24, dev-only nodes nested under app-builder-lib or @electron/rebuild and a deadline of **11 January 2027 00:00 UTC**. The old picomatch exception was removed. These are inherited risks, not proof that a dependency is safe. The two parents require tar 7.x. Forcing a tar 8 override has previously broken the Linux native build. Until the parents support a patched version, restrict builds to verified inputs, isolate runners and avoid signing in the build job. Keep supply scripts and locks under owner review. A new high advisory, critical severity, changed scope, version or expired waiver fails the gate. Avoid blanket extensions. Remove each ID when the parent upgrade ships. A failed gate requires owner review of npm explain, lock diff, clean native rebuild and packaging on Windows and Linux.

Dependabot checks npm and GitHub Actions on Monday, Cargo on Tuesday and Gradle on Wednesday. Compatible versions are grouped by ecosystem. Keep major upgrades separate, inspect lifecycle changes and test native, Android and provider compatibility. Automation cannot authorize a merge. If a change fails, revert the dependency and lock together and repeat the same tests.

## Inventory and licensing

For a new bundled component, add its root to the worker list or renderer set, inspect license and redistribution rights, then run `npm run notices:generate` and review the resulting THIRD_PARTY_NOTICES.md. The generated notices include the MIT reference to Obsidian Minimal, Apache attribution for herdr, fonts, icons and native modules. A reported SPDX license does not confer trademark permission. Escalate disputed rights or incompatible terms before release.

After packaging, produce the npm SPDX using `npm sbom --sbom-format spdx --omit dev > dist/sbom.spdx.json` in Bash. Then run `node scripts/reconcile-sbom.mjs win dist/sbom.spdx.json` or replace win with linux. Reconcile before generating hashes. The script uses target-filtered cargo metadata with the committed lock and may need registry access. It checks node_modules lock identity, worker and renderer dependencies, target Rust graph, ASAR and native payload presence, and byte identity of the packaged notices. Preserve the generated document alongside its target's release assets. Resolve an unexplained missing component before rebuilding.

For Android run `node scripts/reconcile-sbom.mjs android dist/oxespace-android-vX.Y.Z.apk dist/sbom-android.spdx.json` on Ubuntu with unzip and a checkout at the release SHA. The filename must match package.json. This report covers the APK digest, manifest, DEX, native library and selected font entries. It compares both packaged font licenses with repository files. Verify APK signatures separately.

Limitations remain. The npm inventory contains declared runtime dependencies, potentially including unused modules. Cargo metadata describes the normal dependency graph, not linker reachability. Hashes describe selected files in the unpacked desktop staging tree. The Android report does not recover Maven coordinates from bytecode. The checks do not assert complete legal clearance, SLSA compliance or reproducible installer bytes.
