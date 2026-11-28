/**
 * PERF PROBE: the internal MCP server as an agent sees it, hop by hop. Scratch branch only, never merged. It runs on CI
 * through manual-ops.yml `acceptance`. Report only: nothing here fails on a number; a step that cannot be measured
 * prints "not measured" with its reason and the run goes on.
 *
 * Hops: agent → bridge (node, stdio JSON-RPC) → main (HTTP POST 127.0.0.1:<port>/rpc) → tool handler. The bridge is
 * started from the workspace's .mcp.json entry with the test app's port and token (the T8 pattern), so the numbers
 * are the ones an agent in a Code terminal gets. The same calls are also sent straight to /rpc, so the bridge's own
 * cost is the difference. Read tools are cached in main (tool-result-cache.ts), so each tool is timed cold
 * (`fresh: true`) and warm (cached) separately.
 *
 * Output: `[MCP] <section> | <metric> | median=<v> p95=<v> max=<v> <unit> (n=<k>)` and `[MCP-NOTE]` lines in
 * test-results/perf-mcp/results.txt.
 */
import { expect, test } from '@playwright/test'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { launchReal, openRepo, quitReal, realProfile } from './real-app'

const RESULTS = join(process.cwd(), 'test-results', 'perf-mcp', 'results.txt')
const FILES = 2_000
const MODIFIED = 100

type Unit = 'ms' | 'KB' | 'count'
const samples = new Map<string, { section: string; metric: string; unit: Unit; values: number[] }>()
const notes: string[] = []
function add(section: string, metric: string, unit: Unit, value: number): void {
  if (!Number.isFinite(value)) return
  const key = `${section}|${metric}`
  if (!samples.has(key)) samples.set(key, { section, metric, unit, values: [] })
  samples.get(key)!.values.push(Math.round(value * 10) / 10)
}
function note(line: string): void { notes.push(line); console.log(`[MCP-NOTE] ${line}`) }
const q = (values: number[], p: number): number => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] }
async function attempt(what: string, run: () => Promise<void>): Promise<void> {
  try { await run() } catch (error) { note(`${what} | not measured: ${error instanceof Error ? error.message.split('\n')[0].slice(0, 200) : String(error)}`) }
}

type Rpc = { id?: number; result?: { tools?: Array<{ name: string }>; isError?: boolean; content?: Array<{ text?: string }> }; error?: { message: string; code?: number } }

/** A bridge started as .mcp.json writes it, with request→reply timing per id. */
function bridge(command: string, args: string[], env: Record<string, string>) {
  const started = performance.now()
  const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'], shell: /\.cmd$/i.test(command) })
  let buf = '', next = 1
  const waiting = new Map<number, (r: Rpc) => void>()
  child.stdout.on('data', d => {
    buf += String(d); let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1)
      try { const m = JSON.parse(line) as Rpc; if (m.id !== undefined) { waiting.get(m.id)?.(m); waiting.delete(m.id) } } catch { /* not a reply */ }
    }
  })
  const call = (method: string, params: object = {}) => new Promise<{ r: Rpc; ms: number; bytes: number }>(resolve => {
    const id = next++; const t0 = performance.now()
    waiting.set(id, r => resolve({ r, ms: performance.now() - t0, bytes: JSON.stringify(r).length }))
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    setTimeout(() => { if (waiting.delete(id)) resolve({ r: { error: { message: 'timeout 30 s' } }, ms: 30_000, bytes: 0 }) }, 30_000)
  })
  return { started, call, notify: (method: string) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n'), close: () => child.kill() }
}

function buildRepo(repo: string): void {
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=perf', '-c', 'user.email=perf@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { cwd: repo, stdio: 'ignore' })
  const body = (i: number): string => `// mcpfile ${i}\n` + Array.from({ length: 40 }, (_, l) => `export function mcpFunction${i}_${l}(v: number): number { return v * ${l} + ${i} }`).join('\n') + '\n'
  for (let i = 0; i < FILES; i++) {
    const file = join(repo, 'src', `dir-${String(i % 40).padStart(2, '0')}`, `mcpfile-${String(i).padStart(4, '0')}.ts`)
    if (i < 40) mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, body(i))
  }
  writeFileSync(join(repo, 'README.md'), '# mcp perf repo\n')
  git('add', '-A'); git('commit', '-q', '-m', 'files')
  for (let i = 0; i < MODIFIED; i++) {
    const n = i * Math.floor(FILES / MODIFIED)
    const file = join(repo, 'src', `dir-${String(n % 40).padStart(2, '0')}`, `mcpfile-${String(n).padStart(4, '0')}.ts`)
    writeFileSync(file, body(n) + `export const changed${i} = ${i}\n`)
  }
}

function write(): void {
  mkdirSync(dirname(RESULTS), { recursive: true })
  const lines: string[] = []
  for (const s of samples.values()) {
    const v = s.values
    lines.push(v.length === 1 ? `[MCP] ${s.section} | ${s.metric} | value=${v[0]} ${s.unit} (n=1)` : `[MCP] ${s.section} | ${s.metric} | median=${q(v, 0.5)} p95=${q(v, 0.95)} max=${Math.max(...v)} min=${Math.min(...v)} ${s.unit} (n=${v.length})`)
  }
  for (const l of lines) console.log(l)
  writeFileSync(RESULTS, [...lines, ...notes.map(n => `[MCP-NOTE] ${n}`), `[MCP-RAW] ${JSON.stringify(Object.fromEntries([...samples].map(([k, s]) => [k, s.values])))}`].join('\n') + '\n')
}

test('PERF internal MCP: request → response per hop and per tool', async () => {
  test.setTimeout(20 * 60_000)
  const profile = realProfile('perfmcp', { OXESPACE_LOCALE: 'en-US' })
  buildRepo(profile.repo)
  const first = await launchReal(profile)
  try { await openRepo(first.page, profile.repo) } finally { await quitReal(first.app) }
  const { app, page } = await launchReal(profile)
  const clients: Array<ReturnType<typeof bridge>> = []
  try {
    const mcpJson = join(profile.repo, '.mcp.json')
    await expect.poll(() => existsSync(mcpJson), { timeout: 30_000 }).toBe(true)
    const servers = (JSON.parse(readFileSync(mcpJson, 'utf8')) as { mcpServers: Record<string, { command: string; args?: string[]; env?: Record<string, string> }> }).mcpServers
    const entry = Object.entries(servers).find(([k]) => /oxespace/i.test(k))?.[1]
    expect(entry, 'the workspace .mcp.json has the OXESpace entry').toBeTruthy()
    let meta: { port: number; token: string } | undefined
    await expect.poll(() => {
      try { const db = new DatabaseSync(profile.db); meta = db.prepare('SELECT port, token FROM internal_mcp_meta LIMIT 1').get() as typeof meta; db.close() } catch { meta = undefined }
      return Boolean(meta?.port)
    }, { timeout: 30_000 }).toBe(true)
    const env = { ...profile.env, ...(entry!.env ?? {}), OXESPACE_MCP_PORT: String(meta!.port), OXESPACE_MCP_TOKEN: meta!.token }
    const workspaceId = entry!.env?.OXESPACE_WORKSPACE_ID ?? ''
    note(`bridge: ${entry!.command} ${(entry!.args ?? []).filter(a => !a.startsWith('{') && !a.startsWith('[')).join(' ')} · workspace ${workspaceId ? 'set' : 'MISSING'}`)

    // ---- Hop 0: bridge start (node + stdio) → initialize answered (the bridge answers it alone).
    for (let i = 0; i < 5; i++) {
      await attempt(`bridge start ${i}`, async () => {
        const c = bridge(entry!.command, entry!.args ?? [], env)
        const r = await c.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'perf-mcp', version: '0' } })
        if (r.r.error) throw new Error(r.r.error.message)
        add('bridge', 'spawn → initialize answered', 'ms', performance.now() - c.started)
        add('bridge', 'initialize request → reply (bridge only)', 'ms', r.ms)
        c.notify('notifications/initialized')
        const ping = await c.call('ping')
        add('bridge', 'ping request → reply (bridge only)', 'ms', ping.ms)
        if (i < 4) c.close(); else clients.push(c)
      })
    }
    const client = clients[0]
    if (!client) throw new Error('no bridge came up')

    // ---- Direct hop: the test process → main /rpc, no bridge.
    const direct = async (method: string, params: object): Promise<{ ms: number; bytes: number; body: Rpc }> => {
      const t0 = performance.now()
      const res = await fetch(`http://127.0.0.1:${meta!.port}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${meta!.token}`, 'X-OXE-Workspace-Id': workspaceId, 'X-OXE-Request-Id': `perf-${Math.random().toString(36).slice(2)}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30_000)
      })
      const text = await res.text()
      const ms = performance.now() - t0
      let body: Rpc = {}
      try { body = JSON.parse(text) as Rpc } catch { body = { error: { message: `HTTP ${res.status}: ${text.slice(0, 120)}` } } }
      return { ms, bytes: text.length, body }
    }

    // ---- tools/list through the bridge (filtered by the plan) and straight to main.
    for (let i = 0; i < 10; i++) {
      const r = await client.call('tools/list')
      add('tools/list', 'via bridge (agent view)', 'ms', r.ms)
      if (i === 0) { add('tools/list', 'via bridge: payload', 'KB', r.bytes / 1024); add('tools/list', 'via bridge: tools', 'count', r.r.result?.tools?.length ?? 0) }
      await attempt('tools/list direct', async () => {
        const d = await direct('tools/list', {})
        if (d.body.error) throw new Error(d.body.error.message)
        add('tools/list', 'direct to main /rpc', 'ms', d.ms)
        if (i === 0) { add('tools/list', 'direct: payload', 'KB', d.bytes / 1024); add('tools/list', 'direct: tools', 'count', d.body.result?.tools?.length ?? 0) }
      })
    }

    // Every group on, so the app tools are callable (an agent does the same with oxespace_tools_enable).
    const flag = (entry!.args ?? []).indexOf('--enableable-groups')
    const groups = flag >= 0 ? Object.keys(JSON.parse(entry!.args![flag + 1]) as Record<string, unknown>) : []
    for (const group of groups) {
      const r = await client.call('tools/call', { name: 'oxespace_tools_enable', arguments: { group } })
      add('tools_enable', 'per group (bridge only)', 'ms', r.ms)
    }
    const listed = (await client.call('tools/list')).r.result?.tools?.map(t => t.name) ?? []
    note(`groups enabled: ${JSON.stringify(groups)} · ${listed.length} tools listed: ${listed.join(', ')}`)

    // A pane id for the terminal read.
    const paneId = await page.evaluate(async () => (await window.oxe.workspace.list())[0]?.panes?.[0]?.id ?? '')

    const tools: Array<{ label: string; name: string; args: Record<string, unknown> }> = [
      { label: 'ping', name: 'oxespace_ping', args: {} },
      { label: 'capabilities', name: 'oxespace_capabilities', args: {} },
      { label: 'project_context', name: 'oxespace_project_context', args: {} },
      { label: 'list_workspaces', name: 'oxespace_list_workspaces', args: {} },
      { label: 'list_panes', name: 'oxespace_list_panes', args: {} },
      { label: 'git status (100 M)', name: 'oxespace_git', args: { action: 'status' } },
      { label: 'git branch', name: 'oxespace_git', args: { action: 'branch' } },
      { label: 'git diff_summary', name: 'oxespace_git', args: { action: 'diff_summary' } },
      { label: 'git log', name: 'oxespace_git', args: { action: 'log' } },
      { label: 'search files (2k)', name: 'oxespace_search', args: { action: 'files' } },
      { label: "search text 'mcpFunction123_7'", name: 'oxespace_search', args: { action: 'text', query: 'mcpFunction123_7' } },
      { label: "search text 'export' (broad)", name: 'oxespace_search', args: { action: 'text', query: 'export' } },
      { label: 'threads list', name: 'oxespace_threads', args: { action: 'list' } },
      { label: 'terminal output', name: 'oxespace_terminal', args: { action: 'output', paneId, maxChars: 4000 } },
      { label: 'diagnostics', name: 'oxespace_diagnostics', args: {} }
    ]
    for (const t of tools) {
      await attempt(`tool ${t.label}`, async () => {
        let errors = 0, lastError = ''
        for (let i = 0; i < 8; i++) {
          const cold = await client.call('tools/call', { name: t.name, arguments: { ...t.args, fresh: true } })
          if (cold.r.error || cold.r.result?.isError) { errors++; lastError = cold.r.error?.message ?? cold.r.result?.content?.[0]?.text?.slice(0, 160) ?? 'isError'; continue }
          add(`tool via bridge: ${t.label}`, 'cold (fresh: true)', 'ms', cold.ms)
          if (i === 0) add(`tool via bridge: ${t.label}`, 'response size', 'KB', cold.bytes / 1024)
          const warm = await client.call('tools/call', { name: t.name, arguments: t.args })
          if (!warm.r.error) add(`tool via bridge: ${t.label}`, 'warm (cache allowed)', 'ms', warm.ms)
          const d = await direct('tools/call', { name: t.name, arguments: { ...t.args, fresh: true } })
          if (!d.body.error) add(`tool direct to main: ${t.label}`, 'cold (fresh: true)', 'ms', d.ms)
        }
        if (errors) note(`tool ${t.label}: ${errors}/8 calls failed: ${lastError}`)
      })
    }

    // ---- Fan-out: 8 calls at once through one bridge (an agent issuing parallel tool calls), and 4 bridges at once.
    await attempt('fan-out one bridge', async () => {
      for (let round = 0; round < 3; round++) {
        const t0 = performance.now()
        const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => client.call('tools/call', { name: 'oxespace_git', arguments: { action: i % 2 ? 'status' : 'log', fresh: true } })))
        add('fan-out', '8 parallel git calls, one bridge: all answered', 'ms', performance.now() - t0)
        for (const r of rs) add('fan-out', '8 parallel git calls, one bridge: each', 'ms', r.ms)
      }
    })
    await attempt('fan-out four bridges', async () => {
      const more = await Promise.all(Array.from({ length: 4 }, async () => {
        const c = bridge(entry!.command, entry!.args ?? [], env)
        await c.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'perf-mcp-fan', version: '0' } })
        c.notify('notifications/initialized')
        for (const group of groups) await c.call('tools/call', { name: 'oxespace_tools_enable', arguments: { group } })
        return c
      }))
      clients.push(...more)
      for (let round = 0; round < 3; round++) {
        const t0 = performance.now()
        const rs = await Promise.all(more.map(c => c.call('tools/call', { name: 'oxespace_search', arguments: { action: 'text', query: `mcpFunction${100 + round}_3`, fresh: true } })))
        add('fan-out', '4 agents searching at once: all answered', 'ms', performance.now() - t0)
        for (const r of rs) add('fan-out', '4 agents searching at once: each', 'ms', r.ms)
      }
    })

    // ---- The app stays responsive while agents call tools: a renderer frame probe during a burst.
    await attempt('renderer during burst', async () => {
      await page.evaluate(() => {
        const s = { frames: [] as number[], last: performance.now(), on: true }
        ;(window as unknown as { __mcpFrames: typeof s }).__mcpFrames = s
        const tick = (): void => { const now = performance.now(); s.frames.push(now - s.last); s.last = now; if (s.on) requestAnimationFrame(tick) }
        requestAnimationFrame(tick)
      })
      await Promise.all(Array.from({ length: 24 }, (_, i) => client.call('tools/call', { name: i % 3 ? 'oxespace_git' : 'oxespace_search', arguments: i % 3 ? { action: 'status', fresh: true } : { action: 'text', query: `mcpFunction${i}_1`, fresh: true } })))
      const frames = await page.evaluate(() => { const s = (window as unknown as { __mcpFrames: { frames: number[]; on: boolean } }).__mcpFrames; s.on = false; return s.frames.slice(1) })
      for (const f of frames) add('renderer during a 24-call burst', 'frame time', 'ms', f)
      add('renderer during a 24-call burst', 'frames over 50 ms', 'count', frames.filter(f => f > 50).length)
    })
  } finally {
    for (const c of clients) c.close()
    write()
    await quitReal(app)
  }
})
