import { defineConfig } from '@playwright/test'
// Workers import this config: makes every spec's Electron close() finish on Windows (see the helper).
import './e2e/helpers/electron-close'
import { shardExclusions } from './e2e/helpers/ci-shards'
import { scrubLiveAppEnv } from './e2e/helpers/live-app-env'

// Before any worker starts: a run from an OXESpace terminal must never reach the running app (e2e/helpers/live-app-env.ts).
scrubLiveAppEnv()

export default defineConfig({
  testDir: './e2e',
  timeout: 30000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  // Creates the e2e/out junction so the Electron renderer + preload load.
  globalSetup: './e2e/global-setup.ts',
  // Dev tools, not CI smoke — excluded from `npm run test:e2e`. The perf
  // benchmark relaunches Electron per panel (slow) and the screenshot capture is
  // for design review. Run them via `npm run bench:ui` / `npm run shots:ui`.
  testIgnore: [
    ...shardExclusions('smoke'),
    '**/perf-benchmark.spec.ts',
    '**/memory-footprint.spec.ts',
    // The performance gate (bench:ui) measures it on every PR and main run, with a recheck on a fresh runner when it
    // fails (ci.yml perf-recheck); measured here too, a slow runner turned the smoke run red with no recheck.
    '**/perceived-perf.spec.ts',
    '**/browser-preview-performance.spec.ts',
    // Real-PTY load (OXE-120): its own workflow (perf-load.yml), one job per OS; never in the smoke run.
    '**/perf-load.spec.ts',
    // The PTY host in the app (OXE-400): built app, real PTYs, 180 launches; its own workflow (pty-host.yml).
    '**/perf/**',
    '**/screenshots.spec.ts',
    // Pixel-regression suite has its own config and per-platform baselines.
    '**/visual/**',
    // The brand conformance run has its own config (playwright.brand.config.ts) and runs once per platform (OXE-149).
    '**/brand/**',
    // Packaged-artifact smokes need a built installer and are driven by the
    // release leg of CI with OXESPACE_PACKAGED_EXECUTABLE set.
    '**/packaged-linux.spec.ts',
    '**/packaged-win.spec.ts',
    // Acceptance specs are written before the code and stay red until their item lands; they run in their own
    // job (playwright.acceptance.config.ts), never in the smoke run.
    '**/acceptance/**'
  ]
})
