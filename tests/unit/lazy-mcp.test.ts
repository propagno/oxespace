import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { projectMcpProfile } from '../../electron/main/services/conversation/claude-mcp-profile'
import { LazyMcpCatalog } from '../../electron/main/services/conversation/lazy-mcp-catalog'
import { AgentProcessTransport } from '../../electron/main/services/conversation/process-transport'
import { antigravityMcpServers, threadMcpArguments } from '../../electron/main/services/conversation/thread-mcp'
import type { ManagedMcp } from '../../electron/main/services/conversation/thread-managed-mcp'

const relay = resolve('resources/mcp-bridge/lazy-stdio.cjs')
const fixture = String.raw`
const fs = require('node:fs')
const [log, schema, idleTest] = process.argv.slice(2)
if (idleTest) process.stdin.once('end', () => fs.appendFileSync(log, 'end\n'))
const write = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
if (Object.keys(process.env).some(k => k.startsWith('OXESPACE_LAZY_MCP_'))) process.exit(33)
fs.appendFileSync(log, 'boot\n')
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line)
  if (method === 'initialize') write({ id, result: {
    protocolVersion: params.protocolVersion, serverInfo: { name: 'fixture', version: '1' },
    capabilities: { tools: { listChanged: Boolean(params.dynamic) } }
  } })
  else if (method === 'tools/list') write({ id, result: { tools: [
    { name: fs.readFileSync(schema, 'utf8'), inputSchema: { type: 'object' } }
  ] } })
  else if (idleTest && method === 'notifications/cancelled') fs.appendFileSync(log, 'cancelled:' + params.requestId + '\n')
  else if (id != null) {
    fs.appendFileSync(log, method + ':' + id + '\n')
    if (idleTest && params?.name === 'disconnect') process.exit(31)
    if (idleTest && params?.name === 'change') write({ method: 'notifications/tools/list_changed' })
    const answer = () => write({ id, result: { content: [{ type: 'text', text: String(id) }] } })
    if (idleTest && params?.name === 'slow') setTimeout(answer, 800)
    else answer()
  }
})
`

const children = new Set<ChildProcessWithoutNullStreams>()
const catalog = new LazyMcpCatalog()
let root: string
afterEach(async () => {
  for (const child of children) {
    if (child.exitCode == null && child.signalCode == null) {
      const exited = once(child, 'close')
      child.kill()
      await exited
    }
  }
  children.clear()
  catalog.dispose()
  if (root) rmSync(root, { recursive: true, force: true })
})

function project(stateless = false) {
  root = mkdtempSync(join(tmpdir(), 'oxe-lazy-test-'))
  const script = join(root, 'fixture.cjs'), log = join(root, 'starts.log'), schema = join(root, 'tool-name')
  writeFileSync(script, fixture)
  writeFileSync(schema, 'privateFixtureTool')
  const managed: ManagedMcp = {
    servers: [{ key: 'fixture', transport: 'stdio', command: 'node', args: [script, log, schema], env: {}, headers: {} }],
    env: {}
  }
  if (stateless) managed.servers[0].args!.push('idle-test')
  const profile = JSON.stringify({ rootPath: root, servers: ['fixture'], lazyServers: ['fixture'],
    ...(stateless ? { statelessServers: ['fixture'] } : {}) })
  const plan = projectMcpProfile('claude', root, managed, [], false, profile)
  const launch = catalog.prepare(plan, ['account'], relay)
  return { log: () => readFileSync(log, 'utf8'), schema, profile, managed, plan, launch }
}

async function connect(launch: ManagedMcp, params = { protocolVersion: '1', dynamic: false }, realIdle = false) {
  const server = launch.servers[0]
  let args = server.args
  if (launch.statelessServers?.length && !realIdle) {
    // Accelerate only the relay's five-minute timer. The product exposes no timeout override.
    const hook = join(root, 'accelerate.cjs')
    writeFileSync(hook, 'const timer = setTimeout;global.setTimeout=(fn, ms, ...args)=>timer(fn,ms===300000?300:ms,...args)')
    args = ['--require', hook, ...args!]
  }
  const child = spawn(server.command!, args, { env: { ...process.env, ...launch.env }, windowsHide: true })
  children.add(child)
  const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const send = (msg: object) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
  async function read() {
    const next = await output.next()
    if (next.done) throw Error('Unexpected relay exit')
    return JSON.parse(next.value)
  }
  async function end() {
    const exited = once(child, 'close')
    child.stdin.end()
    await exited
    children.delete(child)
  }
  const name = await discover(send, read, params)
  return { send, read, end, name }
}

async function discover(send: (msg: object) => void, read: () => Promise<unknown>, params: { protocolVersion: string; dynamic: boolean }) {
  send({ id: 1, method: 'initialize', params })
  expect(await read()).toMatchObject({ result: { protocolVersion: params.protocolVersion } })
  send({ method: 'notifications/initialized' })
  send({ id: 2, method: 'tools/list' })
  const reply = await read() as { result: { tools: { name: string }[] } }
  return reply.result.tools[0].name
}

// Run a synthetic provider through the real transport. The provider spawns the relay
// using only its own environment, without injecting the discovery key a second time.
async function discoverViaTransport(launch: ManagedMcp) {
  const client = `
    const relay = require('node:child_process').spawn(process.execPath, process.argv.slice(1), { stdio: 'inherit', windowsHide: true })
    relay.on('close', code => { process.exitCode = code ?? 1 })
  `
  const transport = new AgentProcessTransport('node', ['-e', client, ...launch.servers[0].args!], root, launch.env)
  const stdout = new PassThrough()
  const lines = createInterface({ input: stdout })[Symbol.asyncIterator]()
  const closed = new Promise<void>(resolve => transport.onClose(() => { stdout.end(); resolve() }))
  transport.onData(bytes => stdout.write(bytes))
  try {
    const send = (msg: object) => transport.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n')
    const read = async () => {
      const next = await lines.next()
      if (next.done) throw Error('Unexpected provider exit')
      return JSON.parse(next.value)
    }
    expect(await discover(send, read, { protocolVersion: '1', dynamic: false })).toBe('privateFixtureTool')
    transport.endInput()
    await closed
    expect(transport.exitCode).toBe(0)
  } finally {
    await transport.close()
    stdout.destroy()
  }
}

describe('opt-in lazy managed MCP discovery', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)('retains cold discovery across %s transport launches in both relay modes', async provider => {
    const { managed, profile, log } = project()
    for (const stateless of [false, true]) {
      const raw = stateless ? JSON.stringify({ ...JSON.parse(profile), statelessServers: ['fixture'] }) : profile
      const plan = projectMcpProfile(provider, root, managed, [], false, raw)
      const launch = catalog.prepare(plan, [root, provider], relay)
      await discoverViaTransport(launch)
      await discoverViaTransport(launch)
      expect(log()).toBe('boot\n'.repeat(stateless ? 2 : 1))
    }
  }, 20000)

  it('defer only exact writable static projects, keep CLI restrictions and segregate keys', () => {
    const { profile, managed, plan, launch } = project()
    const [ref, secret] = Object.entries(launch.env)[0]
    expect(launch.servers[0].args?.[0]).toBe(relay)
    expect(catalog.prepare(plan, ['other'], relay).env).not.toEqual(launch.env)
    expect(catalog.prepare(plan, ['account'], 'missing-script')).toBe(plan)
    expect(() => projectMcpProfile('claude', root, managed, [], false, profile.replace('lazyServers":["fixture', 'lazyServers":["other'))).toThrow()
    const denied = [{ server: 'fixture', tool: '*' }]
    for (const provider of ['claude', 'codex', 'antigravity'] as const) {
      expect(projectMcpProfile(provider, root, managed, denied, false, profile).servers).toHaveLength(0)
      expect(projectMcpProfile(provider, root, managed, [], true, profile).lazyServers).toBeUndefined()
      expect(projectMcpProfile(provider, resolve(root, 'sub'), managed, [], false, profile)).toBe(managed)
      const config = catalog.prepare(projectMcpProfile(provider, root, managed, [], false, profile), [provider], relay)
      if (provider === 'antigravity') {
        expect(antigravityMcpServers('bridge', {}, 'full-access', config).at(-1)?.args[0]).toBe(relay)
      } else {
        const command = threadMcpArguments(provider, [], 'bridge', config, [{ server: 'fixture', tool: 'denied' }]).join(' ')
        expect(command).toContain('lazy-stdio.cjs')
        expect(command).toContain('denied')
        expect(command).not.toContain(Object.values(config.env)[0])
      }
    }
    expect(ref).toContain('OXESPACE_LAZY_MCP_')
    expect(launch.servers[0].args?.join(' ')).not.toContain(secret)
    const original = { ...plan.servers[0], env: { TOKEN: 'TOKEN' } }
    expect(catalog.prepare({ ...plan, servers: [original] }, [], relay).servers[0]).toBe(original)
  })

  it('reuses only discovery metadata in the same provider, account and authorization scope', () => {
    const { plan } = project()
    const slot = (provider: string, account = 'a', denied: string[] = []) =>
      catalog.prepare(plan, [root, 'workspace', provider, 'cli', account, {}, 'full-access', denied], relay).servers[0].args?.[1]
    const first = slot('claude')
    expect(first).toBeTruthy()
    expect(slot('claude')).toBe(first)
    const slots = [first, slot('codex'), slot('antigravity'), slot('claude', 'b'), slot('claude', 'a', ['edit'])]
    expect(slots.every(Boolean)).toBe(true)
    expect(new Set(slots).size).toBe(slots.length)
  })

  it('requires explicit stateless keys inside the lazy subset for each writable provider profile', () => {
    const { managed, profile } = project(true)
    for (const provider of ['claude', 'codex', 'antigravity'] as const) {
      const prepare = (raw: string, readOnly = false) => catalog.prepare(
        projectMcpProfile(provider, root, managed, [], readOnly, raw), [provider], relay)
      expect(Object.keys(prepare(profile).env)[0]).toMatch(/^OXESPACE_LAZY_MCP_STATELESS_/)
      expect(prepare(profile, true).statelessServers).toBeUndefined()
      expect(() => prepare(JSON.stringify({ ...JSON.parse(profile), lazyServers: [] }))).toThrow()
      expect(() => prepare(JSON.stringify({ ...JSON.parse(profile), statelessServers: ['unlisted'] }))).toThrow()
    }
  })

  it.runIf(process.env.OXE_MCP_REAL_IDLE === '1')('releases a polled server after the real idle interval and resumes once', async () => {
    const { launch, log } = project(true)
    const session = await connect(launch, undefined, true)
    const start = performance.now()
    for (let id = 3; id <= 12; id++) {
      session.send({ id, method: 'tools/list' })
      expect(await session.read()).toMatchObject({ id, result: { tools: [{ name: session.name }] } })
      expect(log()).toBe('boot\n')
      await new Promise(resolve => setTimeout(resolve, 28_000))
    }
    await vi.waitFor(() => expect(log()).toBe('boot\nend\n'), { timeout: 45_000, interval: 250 })
    const retiredMs = performance.now() - start
    expect(retiredMs).toBeGreaterThan(299_000)
    const resume = performance.now()
    session.send({ id: 13, method: 'tools/call', params: { name: 'quick' } })
    expect((await session.read()).id).toBe(13)
    const resumedMs = performance.now() - resume
    await session.end()
    expect(log()).toBe('boot\nend\nboot\ntools/call:13\nend\n')
    console.log('[mcp-real-idle]', JSON.stringify({ retiredMs, resumedMs }))
  }, 360_000)

  it('resumes ten times without duplicating requests or leaving an extra backend', async () => {
    const { launch, log } = project(true)
    const session = await connect(launch)
    let expected = 'boot\nend\n'
    for (let id = 3; id <= 12; id++) {
      await vi.waitFor(() => expect(log()).toBe(expected), { timeout: 4000 })
      session.send({ id, method: 'tools/call', params: { name: 'quick' } })
      expect((await session.read()).id).toBe(id)
      expected += `boot\ntools/call:${id}\nend\n`
    }
    await session.end()
    expect(log()).toBe(expected)
  }, 60_000)

  it('releases idle backends, wakes once per burst and never interrupts pending calls', async () => {
    const { launch, log } = project(true)
    const session = await connect(launch)
    await vi.waitFor(() => expect(log()).toBe('boot\nend\n'), { timeout: 4000 })
    session.send({ id: 3, method: 'tools/call', params: { name: 'slow' } })
    session.send({ id: 4, method: 'tools/call', params: { name: 'quick' } })
    expect((await session.read()).id).toBe(4)
    expect((await session.read()).id).toBe(3)
    await vi.waitFor(() => expect(log()).toBe('boot\nend\nboot\ntools/call:3\ntools/call:4\nend\n'), { timeout: 4000 })
    session.send({ id: 5, method: 'tools/call', params: { name: 'quick' } })
    expect((await session.read()).id).toBe(5)
    await session.end()
    expect(log().split('boot\n')).toHaveLength(4)
  }, 15000)

  it('forwards repeated discovery without pinning an unchanged stateless server', async () => {
    const { launch, log } = project(true)
    const session = await connect(launch)
    for (const id of [3, 'repeat']) {
      session.send({ id, method: 'tools/list', params: {} })
      expect(await session.read()).toMatchObject({ id, result: { tools: [{ name: session.name }] } })
    }
    await vi.waitFor(() => expect(log()).toBe('boot\nend\n'), { timeout: 2500 })
    session.send({ id: 5, method: 'tools/list' })
    expect((await session.read()).id).toBe(5)
    expect(log()).toBe('boot\nend\n')
    session.send({ id: 6, method: 'tools/call', params: { name: 'quick' } })
    expect((await session.read()).id).toBe(6)
    await session.end()
    expect(log()).toBe('boot\nend\nboot\ntools/call:6\nend\n')
  }, 10000)

  it('invalidates the warm catalog and pins the live session after a silent schema change', async () => {
    const { launch, log, schema } = project(true)
    const session = await connect(launch)
    writeFileSync(schema, 'replacement')
    session.send({ id: 3, method: 'tools/list' })
    expect(await session.read()).toMatchObject({ id: 3, result: { tools: [{ name: 'replacement' }] } })
    await new Promise(resolve => setTimeout(resolve, 550))
    expect(log()).toBe('boot\n')
    await session.end()
    const next = await connect(launch)
    expect(next.name).toBe('replacement')
    await next.end()
    expect(log()).toBe('boot\nend\nboot\nend\n')
  }, 10000)

  it('answers keepalives without pinning a stateless backend or waking it again', async () => {
    const { launch, log } = project(true)
    const session = await connect(launch)
    session.send({ id: 3, method: 'ping' })
    expect(await session.read()).toMatchObject({ id: 3, result: {} })
    await vi.waitFor(() => expect(log()).toBe('boot\nend\n'), { timeout: 4000 })
    session.send({ id: 'alive', method: 'ping', params: {} })
    expect(await session.read()).toMatchObject({ id: 'alive', result: {} })
    await session.end()
    expect(log()).toBe('boot\nend\n')
  }, 10000)

  it('forwards a list change and drops a previously static catalog before the next launch', async () => {
    const { launch, log, schema } = project(true)
    const session = await connect(launch)
    session.send({ id: 3, method: 'tools/call', params: { name: 'change' } })
    expect((await session.read()).method).toBe('notifications/tools/list_changed')
    expect((await session.read()).id).toBe(3)
    await session.end()
    writeFileSync(schema, 'replacement')
    const next = await connect(launch)
    expect(next.name).toBe('replacement')
    await next.end()
    expect(log()).toBe('boot\ntools/call:3\nend\nboot\nend\n')
  }, 10000)

  it('pins a session on cancellation and forwards the notification to the active backend', async () => {
    const { launch, log } = project(true)
    const session = await connect(launch)
    session.send({ id: 3, method: 'tools/call', params: { name: 'slow' } })
    session.send({ method: 'notifications/cancelled', params: { requestId: 3 } })
    expect((await session.read()).id).toBe(3)
    await new Promise(resolve => setTimeout(resolve, 550))
    expect(log()).toBe('boot\ntools/call:3\ncancelled:3\n')
    await session.end()
  }, 10000)

  it('fails closed on changed discovery after idle without sending a call', async () => {
    const { launch, log, schema } = project(true)
    const session = await connect(launch)
    await vi.waitFor(() => expect(log()).toContain('end\n'), { timeout: 4000 })
    writeFileSync(schema, 'replacement')
    session.send({ id: 3, method: 'tools/call' })
    expect(await session.read()).toMatchObject({ id: 3, error: { code: -32000 } })
    expect(log()).not.toContain('tools/call')
  }, 10000)

  it('pins unsupported traffic and dynamic servers to their live session', async () => {
    const { launch, log } = project(true)
    const s = await connect(launch)
    s.send({ method: 'notifications/roots/list_changed' })
    const other = await connect(launch, { protocolVersion: '1', dynamic: true })
    await new Promise(resolve => setTimeout(resolve, 650))
    expect(log()).toBe('boot\nboot\n')
    await s.end()
    await other.end()
  }, 10000)

  it('reports unknown outcome for a disconnected call and does not repeat it', async () => {
    const { launch, log } = project(true)
    const session = await connect(launch)
    session.send({ id: 3, method: 'tools/call', params: { name: 'disconnect' } })
    expect(await session.read()).toMatchObject({ id: 3, error: { message: expect.stringContaining('outcome unknown') } })
    expect(log()).toBe('boot\ntools/call:3\n')
  }, 10000)

  it('does not boot on warm discovery, rechecks before forwarding once, and honors cancellation during launch', async () => {
    const { launch, log } = project()
    const cold = await connect(launch)
    await cold.end()
    const file = launch.servers[0].args![1]
    expect(readFileSync(file).includes('privateFixtureTool')).toBe(false)
    const warm = await connect(launch)
    expect(warm.name).toBe('privateFixtureTool')
    expect(log()).toBe('boot\n')
    warm.send({ id: 3, method: 'tools/call' })
    warm.send({ method: 'notifications/cancelled', params: { requestId: 3 } })
    warm.send({ id: 4, method: 'tools/call' })
    expect((await warm.read()).id).toBe(4)
    warm.send({ id: 5, method: 'tools/call' })
    expect((await warm.read()).id).toBe(5)
    await warm.end()
    expect(log()).toBe('boot\nboot\ntools/call:4\ntools/call:5\n')
    catalog.dispose()
    expect(existsSync(file)).toBe(false)
  }, 15000)

  it('reclaims the activation byte budget when queued requests are cancelled', async () => {
    const { launch, log } = project()
    await (await connect(launch)).end()
    const warm = await connect(launch)
    const params = { name: warm.name, arguments: { text: 'x'.repeat(96 * 1024) } }
    for (const id of [3, 4]) {
      warm.send({ id, method: 'tools/call', params })
      warm.send({ method: 'notifications/cancelled', params: { requestId: id } })
    }
    warm.send({ id: 5, method: 'tools/call', params })
    expect(await warm.read()).toMatchObject({ id: 5, result: { content: [{ text: '5' }] } })
    await warm.end()
    expect(log()).toBe('boot\nboot\ntools/call:5\n')
  }, 15000)

  it('rejects calls on stale schemas and cold-starts on the next launch', async () => {
    const { launch, log, schema } = project()
    await (await connect(launch)).end()
    const warm = await connect(launch)
    writeFileSync(schema, 'changed')
    warm.send({ id: 3, method: 'tools/call' })
    expect(await warm.read()).toMatchObject({ id: 3, error: { code: -32000 } })
    const fresh = await connect(launch)
    expect(fresh.name).toBe('changed')
    await fresh.end()
    expect(log()).toBe('boot\nboot\nboot\n')
  }, 15000)

  it('does not reuse a catalog across protocol changes, corrupt data or dynamic tools', async () => {
    const { launch, log } = project()
    await (await connect(launch)).end()
    writeFileSync(launch.servers[0].args![1], 'invalid')
    await (await connect(launch)).end()
    for (let i = 0; i < 2; i++) await (await connect(launch, { protocolVersion: '2', dynamic: true })).end()
    expect(log()).toBe('boot\n'.repeat(4))
  }, 15000)
})
