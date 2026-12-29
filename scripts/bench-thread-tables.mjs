// Run from the candidate worktree with a sibling, clean baseline as the first argument.
// Synthetic local inputs only. Requests are fulfilled from the in-memory builds.
import { build } from 'esbuild'
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { cpus, release, totalmem } from 'node:os'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import assert from 'node:assert/strict'

const [baseline, count = '12', candidate = '.'] = process.argv.slice(2)
assert(baseline && Number.isInteger(+count) && +count > 0 && +count <= 100, 'Expected baseline path and 1–100 pairs')
mkdirSync('dist', { recursive: true })
const dir = mkdtempSync(join('dist', 'thread-tables-'))
const roots = { base: resolve(baseline), candidate: resolve(candidate) }
const commits = Object.fromEntries(Object.entries(roots).map(([name, cwd]) =>
  [name, execFileSync('git', ['rev-parse', 'HEAD'], { cwd, encoding: 'utf8' }).trim()]))

async function bundle(root) {
  const options = {
    absWorkingDir: root, write: false, bundle: true, minify: true, format: 'esm', splitting: true,
    platform: 'browser', jsx: 'automatic', outdir: 'dist', loader: { '.woff': 'file', '.woff2': 'file', '.ttf': 'file', '.svg': 'file' },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{"DEV":false,"PROD":true}', __APP_VERSION__: '"bench"' },
    alias: { '@': join(root, 'src'), '@shared': join(root, 'shared'), '@renderer': join(root, 'src') }
  }
  const renderer = await build({ ...options, plugins: [{
    name: 'probe-main-parser',
    setup(api) {
      api.onLoad({ filter: /threadRenderClient\.ts$/ }, ({ path }) => {
        const source = readFileSync(path, 'utf8')
        const signature = 'function parseThreadMarkdownSync(text: string): ThreadHastRoot {'
        assert(source.includes(signature))
        return { loader: 'ts', contents: source.replace(signature, signature + '\n  window.syncInputs.push(text.length)') }
      })
    }
  }], stdin: { resolveDir: root, loader: 'tsx', contents: `
    import { createRoot } from 'react-dom/client'
    import { flushSync } from 'react-dom'
    import { ThreadMarkdown } from './src/components/Threads/ThreadMarkdown'
    import { requestThreadTree } from './src/components/Threads/threadRenderClient'
    import { observeThreadTiming } from './src/lib/threadTiming'
    import { initI18n } from './src/i18n'
    await initI18n('en')
    const root = createRoot(document.querySelector('main'))
    const durations = []
    observeThreadTiming((key, ms) => durations.push([key, ms]))
    // Grow one mounted answer across the threshold, then check every row.
    window.burst = async seed => {
      const frame = () => new Promise(requestAnimationFrame)
      const text = '| Arquivo | Linhas | Estado | Tempo |\\n| --- | ---: | --- | ---: |\\n'
      const rows = Array.from({length: 500}, (_, i) => '| item-' + i + ' | ' + i + ' | ' + seed + ' | 12 ms |\\n')
      const draw = (n, streaming) => flushSync(() => root.render(
        <ThreadMarkdown key={seed} streaming={streaming} text={text + rows.slice(0,n).join('')} />))
      const gaps = []
      let last = performance.now()
      const start = last
      for (let i = 50; i <= 500; i += 50) {
        draw(i, true)
        await new Promise(done => setTimeout(done, 24))
        const now = performance.now()
        gaps.push(now - last)
        last = now
      }
      draw(500, false)
      await new Promise(resolve => requestThreadTree(text + rows.join(''), resolve))
      await frame()
      await frame()
      const rich = performance.now() - start
      for (let i = 0; i < 4; i++) {
        const more = document.querySelector('[data-ui="md-table"] button')
        if (!more) throw Error('Missing pagination')
        more.click()
        await frame()
      }
      const cells = Array.from(document.querySelectorAll('tbody tr'))
      if (cells.length !== 500 || cells.some((tr,i) => tr.cells[0].textContent !== 'item-' + i ||
        tr.cells[2].textContent !== seed)) throw Error('Burst lost or reordered rows')
      return {rich, gaps, rows: cells.length}
    }
    window.warm = () => new Promise(resolve => requestThreadTree('**warm**', resolve))
    window.bench = async (n, seed) => {
      const extreme = n === 4000
      const head = extreme ? '| x | y |\\n|---|---|\\n' : '| Arquivo | Linhas | Estado | Tempo |\\n| --- | ---: | --- | ---: |\\n'
      const text = head + Array.from({ length:n }, (_, i) => extreme ?
        '|' + i + ' | ' + seed + '|\\n' : '| src/component-' + i + '.tsx | ' + i + ' | ' + seed + ' | 12 ms |\\n').join('')
      window.jobs.length = 0
      window.syncInputs.length = 0
      const draw = streaming => flushSync(() => root.render(<ThreadMarkdown key={seed} streaming={streaming} text={text} />))
      const frame = () => new Promise(requestAnimationFrame)
      durations.length = 0
      const start = performance.now()
      draw(true)
      const sync = performance.now() - start
      if (!document.querySelector('main').textContent.includes(seed)) throw Error('No visible content')
      await frame()
      const raf = performance.now() - start
      const ready = () => document.querySelectorAll('tbody tr').length === Math.min(100,n) &&
        document.querySelector('tbody').textContent.includes(seed)
      while (!ready()) {
        if (performance.now() - start > 15000) throw Error('Missing rich table')
        await frame()
      }
      const rich = performance.now() - start
      const phases = durations.slice()
      const syncInputs = window.syncInputs.slice()
      const jobs = window.jobs.filter(job => job.chars === text.length)
      draw(false)
      // Drain the previous case before starting the next. A non-cacheable
      // tree is tested last, so avoid asking for that one a second time.
      if (!extreme) await new Promise(resolve => requestThreadTree(text, resolve))
      await frame()
      if (!ready()) throw Error('Lost table after completion')
      return { n, chars: text.length, sync, raf, rich, phases, jobs, syncInputs }
    }
  ` } })
  // Test-only clocks. Record queue/boot, worker wall time (including
  // cooperative yields) and return separately, without logging any text.
  const worker = await build({ ...options, footer: { js: `
    const received = new Map()
    const handle = self.onmessage
    const publish = self.postMessage.bind(self)
    const now = () => performance.timeOrigin + performance.now()
    self.onmessage = event => { received.set(event.data.id, now()); handle(event) }
    self.postMessage = message => {
      publish({ ...message, received: received.get(message.id), sent: now() })
      received.delete(message.id)
    }
  ` }, entryPoints: { 'threadRender.worker': 'src/workers/threadRender.worker.ts' },
    alias: { ...options.alias, 'decode-named-character-reference': join(root, 'node_modules/decode-named-character-reference/index.js') } })
  const files = new Map([...renderer.outputFiles, ...worker.outputFiles].map(file => [basename(file.path), file.contents]))
  // esbuild leaves the Vite worker URL literal intact. Serve that entry
  // from the same directory as the synthetic page, isolated per build.
  let replaced = false
  for (const [name, bytes] of files) {
    if (!name.endsWith('.js')) continue
    const source = Buffer.from(bytes).toString()
    if (!source.includes('../../workers/threadRender.worker.ts')) continue
    files.set(name, Buffer.from(source.replace('../../workers/threadRender.worker.ts', './threadRender.worker.js')))
    replaced = true
  }
  assert(replaced, 'Missing worker entry')
  return files
}

const bundles = { base: await bundle(roots.base), candidate: await bundle(roots.candidate) }
const browser = await chromium.launch({ headless: true, executablePath: process.env.OXE_CHROMIUM })
const server = createServer((request, response) => {
  const [, variant, file] = request.url.split('/')
  const files = Object.hasOwn(bundles, variant) && bundles[variant]
  if (files && file === '') {
    response.writeHead(200, { 'Content-Type': 'text/html' })
    return response.end('<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="stdin.css"><main></main><script type="module" src="stdin.js"></script>')
  }
  const body = files && files.get(file)
  if (!body) { response.writeHead(404); return response.end() }
  response.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css' : 'application/javascript' })
  response.end(body)
})
try {
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok))
  const data = { commits, platform: process.platform, arch: process.arch, os: release(), cpu: cpus()[0].model, totalmem: totalmem(),
    node: process.version, chromium: browser.version(), warmup: 1, pairs: +count, samples: [], bursts: [] }
  const page = await browser.newPage()
  // Close only this test browser if an outstanding worker request never resolves.
  const watchdog = setTimeout(() => { void browser.close() }, 60000 + +count * 12000)
  watchdog.unref()
  const errors = []
  data.digests = Object.fromEntries(Object.entries(bundles).map(([name, files]) => {
    const hash = createHash('sha256')
    for (const bytes of files.values()) hash.update(bytes)
    return [name, hash.digest('hex')]
  }))
  await page.addInitScript(() => {
    window.jobs = []
    window.syncInputs = []
    window.pendingJobs = 0
    class ProbeWorker extends Worker {
      starts = new Map()
      constructor(...args) {
        super(...args)
        this.addEventListener('message', ({ data }) => {
          const request = this.starts.get(data.id)
          if (!request) return
          this.starts.delete(data.id)
          window.pendingJobs--
          window.jobs.push({ chars: request.chars, outbound: data.received - request.at,
            work: data.sent - data.received, inbound: performance.timeOrigin + performance.now() - data.sent })
        })
      }
      postMessage(message, ...args) {
        this.starts.set(message.id, { at: performance.timeOrigin + performance.now(), chars: message.text.length })
        window.pendingJobs++
        super.postMessage(message, ...args)
      }
    }
    window.Worker = ProbeWorker
  })
  const open = async variant => {
    await page.goto('http://127.0.0.1:' + server.address().port + '/' + variant + '/')
    await page.waitForFunction(() => typeof window.bench === 'function', undefined, { timeout: 10000 })
  }
  data.probes = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text().slice(0, 200)) })
  for (let i = 0; i <= +count; i++) {
    for (const variant of i % 2 ? ['candidate', 'base'] : ['base', 'candidate']) {
      await open(variant)
      for (const n of [50, 100, 250, 500, ...(i === 1 ? [4000] : [])]) {
        const result = await page.evaluate(([n, token]) => window.bench(n, token), [n, 'r' + i + '-' + n])
        if (variant === 'candidate' && n >= 250) {
          assert(result.phases.some(([key]) => key === 'stream:worker'), 'Worker did not deliver')
          assert(!result.phases.some(([key]) => key === 'stream:parse'),
            'Unexpected synchronous parse ' + JSON.stringify(result))
          assert.deepEqual(result.syncInputs, [])
        }
        if (i) data.samples.push({ variant, pair: i, ...result })
      }
      if (i !== 1) {
        const burst = await page.evaluate(token => window.burst(token), 'burst-' + i)
        if (i) data.bursts.push({ variant, pair: i, ...burst })
      }
      for (const mode of ['cold', 'warm']) {
        await open(variant)
        if (mode === 'warm') {
          await page.evaluate(() => window.warm())
          await page.waitForFunction(() => window.pendingJobs === 0, undefined, { timeout: 10000 })
        }
        const sample = await page.evaluate(token => window.bench(250, token), 'r' + i + '-250')
        if (variant === 'candidate') assert(Number.isFinite(sample.jobs[0]?.work), 'Missing worker measurement')
        if (i) data.probes.push({ variant, pair: i, mode, ...sample })
      }
      writeFileSync(join(dir, 'partial.json'), JSON.stringify(data))
    }
  }
  assert.equal(data.bursts.length, 2 * (+count - 1))
  assert.equal(data.probes.length, +count * 4)
  assert.deepEqual(errors, [])
  assert.equal(data.samples.length, 8 * Number(count) + 2)
  writeFileSync(join(dir, 'result.json'), JSON.stringify(data))
  console.log(dir)
} finally { server.close(); await browser.close() }
