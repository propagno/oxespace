import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const REQUIRED_HEADROOM = 0.05
const budgets = [
  // The main entry is platform-sensitive by a few hundred bytes (Windows
  // source-map/path normalization). Keep a narrow 4 KiB headroom so a valid
  // release is not rejected by runner-specific output while still catching
  // accidental multi-KB regressions.
  // 936 KiB since the MCP app tools and the agent runtime (2026-10): about 96 tools with their descriptions and
  // the agent state engine took the entry from 777 to 882 kB; the 5% headroom rule still holds.
  // 952 KiB since organization policy (roadmap C1, 2026-10): the policy reader and its enforcement in MCP sync and
  // Thread launches brought the entry to 890 kB, under 5% headroom at 936.
  // 1000 KiB since the 1.4 batch (was 960; env scrubbing and the network rule added 9 kB more) (2026-10-30): MCP coverage, config guard and MCP quarantine, memory control, the problem
  // report, the upgrade rehearsal hooks and an idle-close of the (since removed, R1) code index brought the readable, unminified entry to 926 kB,
  // under 5% headroom at 952 KiB. Each of them already loads its heavy parts lazily; minifying the main process is the
  // follow-up that would give this back.
  // 620 KiB since the main process is minified (B8.1, 2026-10-30): esbuild with keepNames took the entry from 914 to
  // 575 kB. Its source maps are written beside it but never referenced or packaged; see scripts/symbolicate-stack.mjs.
  // 8% headroom since OXE-358/155 (2026-11-23, CA-1): the entry took 572 kB in 1.5.2's HML, 7.7%, and every PR that
  // touched the main process risked the train. Services that never run at boot load on first use instead; the
  // 620 KiB budget does not move, and every other budget keeps the 5% rule.
  { label: 'main process entry', dir: 'out/main', match: /^index\.js$/, max: 620 * 1024, headroom: 0.08 },
  // 42 KiB since 1.5.1 (2026-11-13): the preload is one line per channel, and 1.5.1 adds two (the phone's terminal size
  // lease, #780, and the performance journal's report, #786), which took it to about 38.9 kB, past the 5% headroom of 40.
  // Each method is a one-line invoke; nothing heavy lives here.
  { label: 'preload entry', dir: 'out/preload', match: /^index\.cjs$/, max: 42 * 1024 },
  // 320 KiB since the renderer is minified (2026-10): the entry went from 474 kB readable to 246 kB.
  // 299 KiB since #534 (2026-11-03) took the entry to 275 kB: with the 5% headroom, anything past 284 kB fails, the
  // entry's target. The ceiling only ever goes down; new weight in the entry is lazy-loaded instead.
  { label: 'renderer entry', dir: 'out/renderer/assets', match: /^index-.*\.js$/, max: 299 * 1024 },
  { label: 'renderer base CSS', dir: 'out/renderer/assets', match: /^index-.*\.css$/, max: 500 * 1024 },
  // OxeQuery loads on demand; its worker bundles pg, mongodb and ssh2, so it has its own ceiling.
  // 1.6 MiB since the main process is minified (2026-10-30): the worker went from 2.5 MB to 1.4 MB.
  { label: 'OxeQuery worker', dir: 'out/main', match: /^oxequery-worker\.js$/, max: 1.6 * 1024 * 1024 },
  { label: 'OxeQuery view chunk', dir: 'out/renderer/assets', match: /^OxeQueryView-.*\.js$/, max: 320 * 1024 },
  { label: 'OxeQuery CSS', dir: 'out/renderer/assets', match: /^OxeQuery-.*\.css$/, max: 64 * 1024 }
]

let failed = false
for (const budget of budgets) {
  const directory = join(root, budget.dir)
  const matches = readdirSync(directory).filter((name) => budget.match.test(name))
  if (matches.length !== 1) {
    console.error(`[bundle] ${budget.label}: expected one artifact, found ${matches.length}`)
    failed = true
    continue
  }
  const bytes = statSync(join(directory, matches[0])).size
  const limitKb = Math.round(budget.max / 1024)
  const actualKb = Math.round(bytes / 1024)
  const headroom = 1 - bytes / budget.max
  console.log(`[bundle] ${budget.label}: ${actualKb} kB / ${limitKb} kB · ${(headroom * 100).toFixed(1)}% headroom`)
  const required = budget.headroom ?? REQUIRED_HEADROOM
  if (bytes > budget.max * (1 - required)) {
    console.error(`[bundle] ${budget.label}: requires at least ${required * 100}% headroom`)
    failed = true
  }
}

// The main process's source maps are private: every chunk has its .map for reading a reported stack, and no chunk
// may point at one (a sourceMappingURL would have the app, or anyone holding the package, look for it).
const mainFiles = dir => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(entry => entry.isDirectory()
  ? (entry.name === 'chunks' ? mainFiles(join(dir, entry.name)) : [])
  : /\.js$/.test(entry.name) ? [join(dir, entry.name)] : [])
const mainChunks = mainFiles('out/main')
const withoutMap = mainChunks.filter(file => !existsSync(join(root, `${file}.map`)))
const referencing = mainChunks.filter(file => /[#@] sourceMappingURL=/.test(readFileSync(join(root, file), 'utf8')))
console.log(`[bundle] main source maps: ${mainChunks.length - withoutMap.length} of ${mainChunks.length} chunks, ${referencing.length} referencing one`)
if (!mainChunks.length || withoutMap.length || referencing.length) {
  if (withoutMap.length) console.error(`[bundle] main chunks without a source map: ${withoutMap.join(', ')}`)
  if (referencing.length) console.error(`[bundle] main chunks that reference their source map, which must stay private: ${referencing.join(', ')}`)
  failed = true
}

// What the first paint loads: the entry plus every chunk index.html preloads with it. Monaco (4.5 MB) once
// slipped in here through Vite's preload helper; this keeps it, and anything like it, out of the boot path.
const BOOT_BUDGET = 1600 * 1024
const html = readFileSync(join(root, 'out/renderer/index.html'), 'utf8')
const boot = [...html.matchAll(/<(?:script[^>]*src|link[^>]*rel="modulepreload"[^>]*href)="\.\/(assets\/[^"]+\.js)"/g)].map(match => match[1])
const bootBytes = boot.reduce((sum, file) => sum + statSync(join(root, 'out/renderer', file)).size, 0)
const bootNames = boot.map(file => file.replace(/^assets\//, '').replace(/-[\w-]+\.js$/, '')).join(', ')
console.log(`[bundle] renderer boot (${bootNames}): ${Math.round(bootBytes / 1024)} kB / ${BOOT_BUDGET / 1024} kB · ${((1 - bootBytes / BOOT_BUDGET) * 100).toFixed(1)}% headroom`)
if (!boot.length || bootBytes > BOOT_BUDGET * (1 - REQUIRED_HEADROOM)) {
  console.error(`[bundle] renderer boot: requires at least ${REQUIRED_HEADROOM * 100}% headroom`)
  failed = true
}

// Native Rust PTY daemon budget (when built into out/native/).
const rustBinName = process.platform === 'win32' ? 'oxe-pty-daemon.exe' : 'oxe-pty-daemon'
const rustBinPath = join(root, 'out', 'native', rustBinName)
if (existsSync(rustBinPath)) {
  const RUST_DAEMON_BUDGET = 12 * 1024 * 1024
  const rustBytes = statSync(rustBinPath).size
  const headroom = 1 - rustBytes / RUST_DAEMON_BUDGET
  console.log(`[bundle] native Rust PTY daemon (${rustBinName}): ${Math.round(rustBytes / 1024)} kB / ${Math.round(RUST_DAEMON_BUDGET / 1024)} kB · ${(headroom * 100).toFixed(1)}% headroom`)
  if (rustBytes > RUST_DAEMON_BUDGET * (1 - REQUIRED_HEADROOM)) {
    console.error(`[bundle] native Rust PTY daemon: requires at least ${REQUIRED_HEADROOM * 100}% headroom`)
    failed = true
  }
}

if (failed) {
  console.error('[bundle] One or more production artifacts exceeded their budget.')
  process.exit(1)
}
