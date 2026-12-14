#!/usr/bin/env bash
# Run only in the disposable qualification checkout. No signing credentials or release.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${GITHUB_WORKFLOW:-}" == 'Nightly' && "${GITHUB_JOB:-}" == 'rust-qualification' &&
   "${GITHUB_EVENT_NAME:-}" == 'workflow_dispatch' && "${GITHUB_REF:-}" == 'refs/heads/main' &&
   "${GITHUB_REPOSITORY:-}" == 'propagno/oxespace' && "${GITHUB_ACTOR:-}" == 'propagno' &&
   "${GITHUB_TRIGGERING_ACTOR:-}" == 'propagno' && "${QUALIFICATION_SHA:-}" =~ ^[0-9a-f]{40}$ &&
   "$(git rev-parse HEAD)" == "$QUALIFICATION_SHA" ]] || exit 2
mkdir -p reports
# macOS ships Bash 3.2, where an empty command-prefix array trips nounset.
run_playwright() {
  if [[ "$RUNNER_OS" == Linux ]]; then
    bash scripts/run-with-xvfb.sh npx --no-install playwright test "$@"
  else
    npx --no-install playwright test "$@"
  fi
}
case "$1" in
  runtime)
    if [[ "$RUNNER_OS" == Linux && "$RUNNER_ARCH" == X64 ]]; then
      run_playwright --workers=1 --repeat-each=8 --retries=0 quit-many-shells.spec.ts 2>&1 | tee reports/fd-repro.log
    fi
    export OXE_CHAT_REPORT=1 OXE_CHAT_BENCH=1 OXE_CHAT_RUNS=30
    if [[ "$MODE" == stress ]]; then export OXE_CHAT_RUNS=80; fi
    run_playwright --workers=1 --retries=0 \
      oxechat-stream-perf.spec.ts quit-many-shells.spec.ts 2>&1 | tee reports/runtime.log
    node --test scripts/chat-perf-report.test.mjs
    node scripts/chat-perf-report.mjs reports/chat-samples.json > reports/chat-summary.md
    if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then cat reports/chat-summary.md >> "$GITHUB_STEP_SUMMARY"; fi
    ;;
  package)
    case "$RUNNER_OS" in
      Linux) flag=--linux; executable=oxespace ;;
      Windows) flag=--win; executable=OXESpace.exe ;;
      macOS) flag=--mac; executable=OXESpace.app/Contents/MacOS/OXESpace ;;
      *) exit 2 ;;
    esac
    arch=$(node -p process.arch)
    npx --no-install electron-builder "$flag" "--$arch" --dir --config.npmRebuild=false \
      --config.directories.output=dist/qualification --publish never 2>&1 | tee reports/package.log
    case "$RUNNER_OS" in
      Linux) dirs=(dist/qualification/linux*-unpacked) ;;
      Windows) dirs=(dist/qualification/win-unpacked) ;;
      macOS) dirs=(dist/qualification/mac*) ;;
    esac
    [[ ${#dirs[@]} == 1 && -d "${dirs[0]}" ]]
    source_dir=${dirs[0]}
    npm run verify:packaged-native -- "$source_dir"
    if [[ "$RUNNER_OS" == Linux ]]; then
      executable=$(find "$source_dir" -maxdepth 1 -type f -perm -u+x -iname 'oxespace*' -printf '%f\n')
      [[ -n "$executable" && -f "$source_dir/$executable" ]]
    fi
    fuse="$executable"
    if [[ "$RUNNER_OS" == macOS ]]; then fuse=OXESpace.app; fi
    node scripts/check-fuses.mjs --app "$source_dir/$fuse"
    copy=dist/qualification/test-copy
    [[ ! -e "$copy" ]]
    cp -R "$source_dir" "$copy"
    npx --no-install @electron/fuses write --app "$copy/$fuse" EnableNodeCliInspectArguments=on
    node scripts/check-fuses.mjs --app "$copy/$fuse" --test-copy-of "$source_dir/$fuse"
    if [[ "$RUNNER_OS" == macOS ]]; then
      # The test copy needs a new local ad hoc signature after changing the inspector fuse.
      codesign --force --deep --sign - "$copy/OXESpace.app"
    fi
    export OXESPACE_PACKAGED_EXECUTABLE
    OXESPACE_PACKAGED_EXECUTABLE=$(node -p "require('node:fs').realpathSync.native(process.argv[1])" "$copy/$executable")
    run_playwright --config playwright.tools.config.ts \
      packaged-recovery.spec.ts --workers=1 --retries=0 2>&1 | tee reports/recovery.log
    ;;
  *) exit 2 ;;
esac
