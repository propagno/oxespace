// Run from repository root. Uses only list/discovery requests over stdio and a loopback fixture.
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { once } = require('node:events')
const { readFileSync, writeFileSync } = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const { join } = require('node:path')
const { createInterface } = require('node:readline')
const { pathToFileURL } = require('node:url')
const esbuild = require('esbuild')

const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
const bridge = 'resources/mcp-bridge/oxespace-mcp.cjs'
const registry = 'electron/main/mcp-internal/capability-registry.ts'
const now = () => performance.now()
const round = n => Math.round(n * 100) / 100
const hash = s => createHash('sha256').update(s).digest('hex')
const summary = a => {
  const sorted = a.slice().sort((x, y) => x - y)
  const p = fraction => round(sorted[Math.ceil(fraction * sorted.length) - 1])
  return { n: a.length, p50: p(0.5), p95: p(0.95), max: p(1), ms: a.map(round) }
}

function evaluate(code, load = require) {
  const mod = { exports: {} }
  new Function('require', 'module', 'exports', '__dirname', '__filename', code)(load, mod, mod.exports, __dirname, __filename)
  return mod.exports
}

// Obtain the actual descriptors without invoking a single tool. For cloned names,
// mirror the route ownership of the source entry in a private in-memory manifest.
const api = evaluate(esbuild.buildSync({
  stdin: { contents: `
    export { activeTools } from './electron/main/mcp-internal/tool-registry'
    export { routesFor } from './electron/main/mcp-internal/capability-registry'
    export { collectToolPages } from './electron/main/services/mcp-tool-pages'
  `, resolveDir: process.cwd(), loader: 'ts' },
  define: { 'import.meta.url': JSON.stringify(pathToFileURL(join(process.cwd(), 'electron/main/agent-text.ts')).href) },
  platform: 'node', bundle: true, packages: 'external', write: false, format: 'cjs'
}).outputFiles[0].text)
const source = api.activeTools()
const compiled = esbuild.transformSync(readFileSync(registry, 'utf8'), { loader: 'ts', format: 'cjs' }).code

function catalog(n) {
  const coverage = {}
  const entries = Array.from({ length: n }, (_, i) => {
    const entry = source[i % source.length]
    const suffix = i < source.length ? '' : '_fixture_' + i
    const name = entry.descriptor.name + suffix
    for (const route of api.routesFor(entry)) {
      const group = coverage[route.domain] ??= { tools: {} }
      group.tools[route.id.replace(entry.descriptor.name, name)] = route.level
    }
    return { ...entry, descriptor: { ...entry.descriptor, name } }
  })
  const { capabilityRegistry } = evaluate(compiled, ref =>
    ref.endsWith('/mcp-coverage') ? { MCP_COVERAGE: coverage } : require(ref))
  const start = now()
  const index = capabilityRegistry(entries)
  return { index, registerMs: round(now() - start), names: entries.map(e => e.descriptor.name) }
}

function host(port, modern) {
  const started = now()
  const child = spawn(process.execPath, [bridge], { windowsHide: true, env: {
    SystemRoot: process.env.SystemRoot, OXESPACE_MCP_PORT: String(port), OXESPACE_MCP_TOKEN: 'isolated-synthetic'
  } })
  const exited = once(child, 'exit')
  const requests = new Map()
  let sequence = 0
  const lines = createInterface({ input: child.stdout })
  lines.on('line', line => {
    const { id, result, error } = JSON.parse(line)
    const waiting = requests.get(id)
    assert.ok(waiting, 'Unexpected response ID')
    requests.delete(id)
    clearTimeout(waiting.timer)
    if (error) waiting.reject(new Error(JSON.stringify(error)))
    else waiting.resolve({ result, bytes: Buffer.byteLength(line) + 1 })
  })
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => reject(new Error('Fixture timeout')), 20000)
    requests.set(id, { resolve, reject, timer })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  return {
    async start() {
      if (modern) {
        const response = await call('server/discover', { _meta: meta })
        assert.ok(response.result.supportedVersions.includes('2026-07-28'))
      } else {
        await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fixture', version: '1' } })
        child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
      }
      return round(now() - started)
    },
    async list(expected) {
      const t = now()
      let pages = 0, bytes = 0
      const tools = await api.collectToolPages(async params => {
        const response = await call('tools/list', modern ? { ...params, _meta: meta } : params)
        bytes += response.bytes
        pages++
        return response.result
      })
      const ms = now() - t
      assert.deepEqual(tools.map(tool => tool.name), expected)
      return { ms, pages, bytes }
    },
    async stop() {
      child.stdin.end()
      await exited
      assert.equal(requests.size, 0)
    }
  }
}

async function measure(n) {
  const { index, registerMs, names } = catalog(n)
  let conditional = false, revoked = false
  const totals = { posts: 0, hits: 0, bytes: 0 }
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', c => { raw += c })
    req.on('end', () => {
      const { id, method, params } = JSON.parse(raw)
      assert.equal(method, 'tools/list')
      const { result } = index.list(undefined, name => !revoked || name !== names[0], conditional ? params?.ifNoneMatch : undefined)
      const payload = JSON.stringify({ jsonrpc: '2.0', id, result })
      totals.posts++
      totals.bytes += Buffer.byteLength(payload)
      if (result.notModified) totals.hits++
      res.end(payload)
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const port = server.address().port
  const legacy = host(port, false)
  const run = { n, registerMs, revision: index.revision }
  const timed = async (repeats, width = 1) => {
    const times = []
    const before = { ...totals }
    const cpu = process.cpuUsage()
    for (let i = 0; i < repeats; i++) {
      const batch = await Promise.all(Array.from({ length: width }, () => legacy.list(names)))
      times.push(...batch.map(item => item.ms))
    }
    const used = process.cpuUsage(cpu)
    const posts = totals.posts - before.posts
    assert.equal(posts, repeats * width)
    return { ...summary(times), parentCpuMs: round((used.user + used.system) / 1000),
      rpcBytesPerList: round((totals.bytes - before.bytes) / posts), hits: totals.hits - before.hits }
  }
  try {
    run.startMs = await legacy.start()
    run.cold = await legacy.list(names)
    run.control = await timed(30)
    conditional = true
    run.conditional = await timed(30)
    run.parallel = await timed(5, 4)
    assert.equal(run.conditional.hits, 30)
    assert.equal(run.parallel.hits, 20)
    revoked = true
    run.revoked = await legacy.list(names.slice(1))
    revoked = false
    await legacy.list(names)
  } finally { await legacy.stop() }
  const modern = host(port, true)
  try {
    const hits = totals.hits
    run.reconnectMs = await modern.start()
    run.walk = await modern.list(names)
    assert.equal(totals.hits - hits, run.walk.pages - 1)
    run.repeatWalk = await modern.list(names)
    run.totals = totals
  } finally { await modern.stop(); server.close() }
  return run
}

async function main() {
  const data = { date: new Date().toISOString(), node: process.version, platform: process.platform, cpu: os.cpus()[0].model,
    bridgeHash: hash(readFileSync(bridge)), registryHash: hash(readFileSync(registry)), realCount: source.length, runs: [] }
  for (const n of new Set([50, source.length, 100, 250, 500, 1000])) {
    const run = await measure(n)
    data.runs.push(run)
    console.log(n, run.control.p95, run.conditional.p95, run.parallel.p95, run.walk.pages)
  }
  writeFileSync(join(__dirname, 'results.json'), JSON.stringify(data, null, 2) + '\n')
}
main().catch(error => { console.error(error.message); process.exit(1) })
