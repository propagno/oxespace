/**
 * PERF PROBE: OxeQuery against REAL databases (PostgreSQL 16 and MongoDB 7 in Docker), in the built app with real
 * services (OXESPACE_E2E_MOCK_NATIVE=0). Scratch branch only, never merged. It runs on CI through manual-ops.yml
 * `acceptance` with os=ubuntu-24.04 (Windows runners have no Linux containers). Report only: nothing fails on a
 * number; a step that cannot be measured prints "not measured" with its reason.
 *
 * Two layers: the API as the window calls it (window.oxe.oxeQuery.call → main → worker thread → driver), and the UI a
 * person uses (Monaco editor, Run, the virtualized result grid, scrolling 100,000 rows).
 *
 * Output: `[OQ] <section> | <metric> | median=<v> p95=<v> max=<v> <unit> (n=<k>)` and `[OQ-NOTE]` lines in
 * test-results/perf-oxequery/results.txt.
 */
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { launchReal, openRepo, quitReal, realProfile } from './real-app'

const RESULTS = join(process.cwd(), 'test-results', 'perf-oxequery', 'results.txt')
const PG = `perfoq-pg-${process.pid}`
const MONGO = `perfoq-mongo-${process.pid}`
const ROWS = 200_000
const DOCS = 50_000

type Unit = 'ms' | 'KB' | 'MB' | 'count' | 'rows/s'
const samples = new Map<string, { section: string; metric: string; unit: Unit; values: number[] }>()
const notes: string[] = []
function add(section: string, metric: string, unit: Unit, value: number): void {
  if (!Number.isFinite(value)) return
  const key = `${section}|${metric}`
  if (!samples.has(key)) samples.set(key, { section, metric, unit, values: [] })
  samples.get(key)!.values.push(Math.round(value * 10) / 10)
}
function note(line: string): void { notes.push(line); console.log(`[OQ-NOTE] ${line}`) }
const q = (values: number[], p: number): number => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] }
async function attempt(what: string, run: () => Promise<void>): Promise<void> {
  try { await run() } catch (error) { note(`${what} | not measured: ${error instanceof Error ? error.message.split('\n')[0].slice(0, 240) : String(error)}`) }
}
function write(): void {
  mkdirSync(dirname(RESULTS), { recursive: true })
  const lines: string[] = []
  for (const s of samples.values()) {
    const v = s.values
    lines.push(v.length === 1 ? `[OQ] ${s.section} | ${s.metric} | value=${v[0]} ${s.unit} (n=1)` : `[OQ] ${s.section} | ${s.metric} | median=${q(v, 0.5)} p95=${q(v, 0.95)} max=${Math.max(...v)} min=${Math.min(...v)} ${s.unit} (n=${v.length})`)
  }
  for (const l of lines) console.log(l)
  writeFileSync(RESULTS, [...lines, ...notes.map(n => `[OQ-NOTE] ${n}`), `[OQ-RAW] ${JSON.stringify(Object.fromEntries([...samples].map(([k, s]) => [k, s.values])))}`].join('\n') + '\n')
}

const docker = (...args: string[]): string => execFileSync('docker', args, { encoding: 'utf8', timeout: 300_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const tryIt = (run: () => unknown): boolean => { try { run(); return true } catch { return false } }
async function until(label: string, check: () => boolean, ms = 180_000): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 1000)) }
  throw new Error(`timed out: ${label}`)
}
const hostPort = (name: string, port: number): number => Number(docker('port', name, `${port}/tcp`).split('\n')[0].split(':').pop())

/** One OxeQuery op from the window, timed around the IPC call, with the JSON size of what came back. */
async function oq<T>(page: Page, op: string, input: unknown): Promise<{ ms: number; bytes: number; out: T }> {
  const r = await page.evaluate(async ({ op, input }) => {
    const call = (window as unknown as { oxe: { oxeQuery: { call: (op: string, input: unknown) => Promise<unknown> } } }).oxe.oxeQuery.call
    const t0 = performance.now()
    const res = await call(op, input) as { ok: boolean; value?: unknown; error?: { code?: string; message?: string } }
    const ms = performance.now() - t0
    let bytes = -1
    try { bytes = JSON.stringify(res).length } catch { /* not serializable */ }
    return { ms, bytes, out: res?.ok ? res.value as never : undefined, error: res?.ok ? undefined : `${res?.error?.code ?? '?'}: ${res?.error?.message ?? JSON.stringify(res).slice(0, 160)}` }
  }, { op, input }) as { ms: number; bytes: number; out: T; error?: string }
  // OxeQuery answers { ok, value } or { ok: false, error }: an error is a failed step, not a fast sample.
  if (r.error) throw new Error(`${op} → ${r.error}`)
  return r
}

test('PERF OxeQuery on real PostgreSQL and MongoDB', async () => {
  test.setTimeout(30 * 60_000)
  let engine = ''
  try { engine = docker('info', '--format', '{{.OSType}}') } catch { /* none */ }
  test.skip(engine !== 'linux', `needs a Docker daemon with Linux containers (got "${engine || 'none'}")`)

  // ---- Databases: PostgreSQL with a 200k-row table (wide-ish), MongoDB with 50k documents.
  let t = Date.now()
  tryIt(() => docker('rm', '-f', PG)); tryIt(() => docker('rm', '-f', MONGO))
  docker('run', '-d', '--name', PG, '-e', 'POSTGRES_USER=app', '-e', 'POSTGRES_DB=shop', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-p', '127.0.0.1::5432', 'docker.io/library/postgres:16-alpine')
  docker('run', '-d', '--name', MONGO, '-p', '127.0.0.1::27017', 'docker.io/library/mongo:7')
  await until('postgres accepts connections', () => tryIt(() => docker('exec', PG, 'psql', '-U', 'app', '-d', 'shop', '-tAc', 'SELECT 1')))
  docker('exec', PG, 'psql', '-v', 'ON_ERROR_STOP=1', '-U', 'app', '-d', 'shop', '-c',
    `CREATE TABLE orders AS SELECT g AS id, 'customer-' || (g % 5000) AS customer, (g % 97) * 1.25 AS amount, now() - (g || ' minutes')::interval AS created_at,
       md5(g::text) AS ref, CASE WHEN g % 3 = 0 THEN 'paid' WHEN g % 3 = 1 THEN 'open' ELSE 'void' END AS status, repeat('x', 40) AS note
     FROM generate_series(1, ${ROWS}) g; ALTER TABLE orders ADD PRIMARY KEY (id); ANALYZE orders;`)
  await until('mongo answers', () => tryIt(() => docker('exec', MONGO, 'mongosh', '--quiet', '--eval', 'db.runCommand({ ping: 1 }).ok')))
  docker('exec', MONGO, 'mongosh', '--quiet', 'shop', '--eval',
    `const b=[]; for (let i=0;i<${DOCS};i++){ b.push({ n:i, customer:'customer-'+(i%5000), amount:(i%97)*1.25, tags:['a','b','c'].slice(0,i%3+1), nested:{ x:i, y:'y'+i } }); if (b.length===5000){ db.orders.insertMany(b); b.length=0 } } if (b.length) db.orders.insertMany(b)`)
  note(`setup: postgres ${ROWS} rows + mongo ${DOCS} docs ready in ${Date.now() - t} ms`)
  const pgPort = hostPort(PG, 5432)
  const mongoPort = hostPort(MONGO, 27017)

  const profile = realProfile('perfoq', { OXESPACE_LOCALE: 'en-US', OXESPACE_E2E_MOCK_NATIVE: '0' })
  const { app, page } = await launchReal(profile)
  try {
    await openRepo(page, profile.repo)

    // ---- Connect.
    let pgId = '', mongoId = ''
    await attempt('connections.save postgres', async () => {
      const r = await oq<{ id: string }>(page, 'connections.save', { name: 'perf-pg', engine: 'postgres', host: '127.0.0.1', port: pgPort, database: 'shop', username: 'app', maxRows: 100_000, statementTimeoutMs: 120_000 })
      pgId = r.out.id; add('connect', 'connections.save (postgres)', 'ms', r.ms)
    })
    await attempt('connections.save mongo', async () => {
      const r = await oq<{ id: string }>(page, 'connections.save', { name: 'perf-mongo', engine: 'mongodb', host: '127.0.0.1', port: mongoPort, database: 'shop' })
      mongoId = r.out.id; add('connect', 'connections.save (mongodb)', 'ms', r.ms)
    })
    for (let i = 0; i < 5; i++) {
      await attempt('connections.test postgres', async () => {
        const r = await oq<{ ok: boolean; latencyMs?: number; message: string }>(page, 'connections.test', { id: pgId })
        if (!r.out.ok) throw new Error(r.out.message)
        add('connect', 'connections.test postgres: window round trip', 'ms', r.ms)
        if (r.out.latencyMs !== undefined) add('connect', 'connections.test postgres: server-side latency', 'ms', r.out.latencyMs)
      })
      await attempt('connections.test mongo', async () => {
        const r = await oq<{ ok: boolean; latencyMs?: number; message: string }>(page, 'connections.test', { id: mongoId })
        if (!r.out.ok) throw new Error(r.out.message)
        add('connect', 'connections.test mongodb: window round trip', 'ms', r.ms)
      })
    }

    // ---- SQL through the API.
    await attempt('first statement', async () => {
      const r = await oq<{ durationMs: number }>(page, 'sql.run', { connectionId: pgId, sql: 'SELECT 1' })
      add('sql (API)', 'first statement of the session (opens the session)', 'ms', r.ms)
    })
    for (let i = 0; i < 10; i++) await attempt('SELECT 1', async () => { add('sql (API)', 'SELECT 1, warm: window round trip', 'ms', (await oq(page, 'sql.run', { connectionId: pgId, sql: 'SELECT 1' })).ms) })
    for (let i = 0; i < 5; i++) {
      await attempt('first page', async () => {
        const r = await oq<{ durationMs: number; rows: unknown[]; pageId?: string }>(page, 'sql.run', { connectionId: pgId, sql: 'SELECT * FROM orders ORDER BY id', maxRows: 500, paged: true })
        add('sql (API)', 'SELECT * 200k rows, paged: first 500 rows in the window', 'ms', r.ms)
        add('sql (API)', 'SELECT * 200k rows, paged: server/worker durationMs', 'ms', r.out.durationMs)
        if (i === 0) add('sql (API)', 'first page payload', 'KB', r.bytes / 1024)
      })
    }
    for (let i = 0; i < 3; i++) {
      await attempt('100k at once', async () => {
        const r = await oq<{ durationMs: number; rows: unknown[]; truncated: boolean; limitedBy?: string }>(page, 'sql.run', { connectionId: pgId, sql: 'SELECT * FROM orders ORDER BY id', maxRows: 100_000 })
        add('sql (API)', '100,000 rows in one call: window round trip', 'ms', r.ms)
        add('sql (API)', '100,000 rows in one call: server/worker durationMs', 'ms', r.out.durationMs)
        add('sql (API)', '100,000 rows in one call: payload', 'MB', r.bytes / 1048576)
        add('sql (API)', '100,000 rows in one call: rows/s to the window', 'rows/s', r.out.rows.length / (r.ms / 1000))
        if (i === 0) note(`100k call: ${r.out.rows.length} rows, truncated=${r.out.truncated}, limitedBy=${r.out.limitedBy ?? '-'}`)
      })
    }
    await attempt('paging walk', async () => {
      const t0 = Date.now()
      let r = await oq<{ rows: unknown[]; pageId?: string }>(page, 'sql.run', { connectionId: pgId, sql: 'SELECT * FROM orders ORDER BY id', maxRows: 5_000, paged: true })
      let rows = r.out.rows.length, pages = 1
      while (r.out.pageId && rows < 100_000) {
        r = await oq(page, 'sql.more', { connectionId: pgId, pageId: r.out.pageId, maxRows: 5_000 })
        add('sql (API)', 'sql.more: next 5,000 rows', 'ms', r.ms)
        rows += r.out.rows.length; pages++
      }
      add('sql (API)', 'paging walk to 100,000 rows (20 × 5,000): total', 'ms', Date.now() - t0)
      note(`paging walk: ${rows} rows in ${pages} pages`)
    })
    for (let i = 0; i < 3; i++) {
      await attempt('cancel', async () => {
        const r = await page.evaluate(async (id) => {
          const call = (window as unknown as { oxe: { oxeQuery: { call: (op: string, input: unknown) => Promise<unknown> } } }).oxe.oxeQuery.call
          const running = call('sql.run', { connectionId: id, sql: 'SELECT pg_sleep(30)' }).then((res: unknown) => { const v = res as { ok?: boolean; error?: { code?: string } }; return v?.ok ? 'finished' : `error ${v?.error?.code ?? '?'}` }, (e: unknown) => String((e as { code?: string })?.code ?? e))
          await new Promise(res => setTimeout(res, 800))
          const t0 = performance.now()
          await call('sql.cancel', { connectionId: id })
          const cancelAnswered = performance.now() - t0
          const outcome = await running
          return { cancelAnswered, settled: performance.now() - t0, outcome }
        }, pgId)
        add('sql (API)', 'cancel a running pg_sleep(30): sql.cancel answered', 'ms', r.cancelAnswered)
        add('sql (API)', 'cancel a running pg_sleep(30): the run settles', 'ms', r.settled)
        if (i === 0) note(`cancel outcome: ${r.outcome}`)
      })
    }
    await attempt('aggregate', async () => {
      for (let i = 0; i < 5; i++) {
        const r = await oq<{ durationMs: number }>(page, 'sql.run', { connectionId: pgId, sql: 'SELECT status, count(*), sum(amount) FROM orders GROUP BY status' })
        add('sql (API)', 'GROUP BY over 200k rows: window round trip', 'ms', r.ms)
      }
    })

    // ---- Mongo through the API.
    for (let i = 0; i < 5; i++) {
      await attempt('mongo.find', async () => {
        const r = await oq<{ documents: string[]; durationMs: number }>(page, 'mongo.find', { connectionId: mongoId, database: 'shop', collection: 'orders', limit: 1000 })
        add('mongo (API)', 'find 1,000 docs: window round trip', 'ms', r.ms)
        if (i === 0) add('mongo (API)', 'find 1,000 docs: payload', 'KB', r.bytes / 1024)
      })
      await attempt('mongo.aggregate', async () => {
        const r = await oq<{ durationMs: number }>(page, 'mongo.aggregate', { connectionId: mongoId, database: 'shop', collection: 'orders', pipeline: '[{"$group":{"_id":"$customer","total":{"$sum":"$amount"}}},{"$sort":{"total":-1}},{"$limit":100}]' })
        add('mongo (API)', '$group over 50k docs: window round trip', 'ms', r.ms)
      })
    }

    // ---- The UI: data mode, the connection, a query tab (Monaco), Run, the grid, scrolling.
    await attempt('UI', async () => {
      const t0 = Date.now()
      await page.locator('[data-app-mode="data"]').first().click()
      await expect(page.locator('.oq-view')).toBeVisible({ timeout: 30_000 })
      add('UI', 'data mode click → OxeQuery view visible', 'ms', Date.now() - t0)
      const item = page.getByText('perf-pg', { exact: true }).first()
      await item.waitFor({ timeout: 15_000 })
      const t1 = Date.now()
      await item.dblclick()
      await expect(page.getByRole('tab', { name: 'perf-pg', exact: true })).toBeVisible({ timeout: 60_000 })
      add('UI', 'open the connection → its tab', 'ms', Date.now() - t1)
      const t2 = Date.now()
      const editor = page.locator('.oq-editor .monaco-editor')
      if (!(await editor.isVisible())) await page.getByRole('button', { name: 'New query' }).first().click({ timeout: 10_000 })
      await editor.waitFor({ state: 'visible', timeout: 60_000 })
      add('UI', 'query tab → Monaco editor ready (first SQL tab)', 'ms', Date.now() - t2)
      const limit = page.locator('.oq-editor-toolbar select.oq-select').first()
      await limit.selectOption('100000').catch(async () => { note('UI: the 100000 row limit is not offered; using the largest one') ; const v = await limit.locator('option').last().getAttribute('value'); if (v) await limit.selectOption(v) })
      await editor.click()
      await page.keyboard.press('Control+A')
      await page.keyboard.type('SELECT * FROM orders ORDER BY id')
      const status = page.locator('.oq-results-bar .oq-muted')
      const grid = page.locator('.oq-grid')
      for (let i = 0; i < 3; i++) {
        const t3 = await page.evaluate(() => performance.now())
        await page.getByRole('button', { name: /^Run\b/ }).first().click()
        await expect(status).toHaveText(/[\d,.]+ rows/, { timeout: 120_000 })
        await grid.locator('[role=rowheader]').first().waitFor({ timeout: 30_000 })
        const t4 = await page.evaluate(() => new Promise<number>(res => requestAnimationFrame(() => requestAnimationFrame(() => res(performance.now())))))
        add('UI', 'Run 100k rows → status shows the count and the first rows painted', 'ms', t4 - t3)
        if (i === 0) note(`UI status after run: "${await status.textContent()}" · aria-rowcount=${await grid.getAttribute('aria-rowcount')}`)
      }
      // Scrolling the virtualized grid: frame time per step and the lag until the right rows are painted.
      const scroll = await page.evaluate(async () => {
        const el = document.querySelector('.oq-grid') as HTMLElement
        const frames: number[] = [], lag: number[] = []
        let last = performance.now()
        const step = Math.max(400, el.clientHeight * 0.9)
        for (let i = 0; i < 120; i++) {
          el.scrollTop = i < 100 ? el.scrollTop + step : el.scrollHeight * Math.random()
          const want = Math.floor(el.scrollTop / 26) + 1
          const t0 = performance.now()
          for (;;) {
            await new Promise(res => requestAnimationFrame(res))
            const heads = [...el.querySelectorAll('[role=rowheader]')].map(n => Number(n.textContent))
            if (heads.some(h => Math.abs(h - want) <= 10) || performance.now() - t0 > 1000) break
          }
          const now = performance.now(); lag.push(now - t0); frames.push(now - last); last = now
        }
        // A jump to the end and back to the top.
        const t1 = performance.now(); el.scrollTop = el.scrollHeight; await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)))
        const toEnd = performance.now() - t1
        return { frames, lag, toEnd, height: el.scrollHeight }
      })
      for (const f of scroll.lag) add('UI grid scroll (100k rows)', 'scroll step → right rows painted', 'ms', f)
      add('UI grid scroll (100k rows)', 'steps slower than 50 ms', 'count', scroll.lag.filter(v => v > 50).length)
      add('UI grid scroll (100k rows)', 'jump to the end → painted', 'ms', scroll.toEnd)
      const mem = await page.evaluate(() => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0)
      if (mem) add('UI', 'renderer JS heap with 100k rows loaded', 'MB', mem / 1048576)
    })
  } finally {
    write()
    await quitReal(app)
    tryIt(() => docker('rm', '-f', PG)); tryIt(() => docker('rm', '-f', MONGO))
  }
})
