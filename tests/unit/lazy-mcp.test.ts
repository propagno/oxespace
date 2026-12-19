import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { projectMcpProfile } from '../../electron/main/services/conversation/claude-mcp-profile'
import { LazyMcpCatalog } from '../../electron/main/services/conversation/lazy-mcp-catalog'
import { antigravityMcpServers, threadMcpArguments } from '../../electron/main/services/conversation/thread-mcp'
import type { ManagedMcp } from '../../electron/main/services/conversation/thread-managed-mcp'

const relay = resolve('resources/mcp-bridge/lazy-stdio.cjs')
const fixture = String.raw`
const fs = require('node:fs')
const [log, schema] = process.argv.slice(2)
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
  else if (id != null) {
    fs.appendFileSync(log, method + ':' + id + '\n')
    write({ id, result: { content: [{ type: 'text', text: String(id) }] } })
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

function project() {
  root = mkdtempSync(join(tmpdir(), 'oxe-lazy-test-'))
  const script = join(root, 'fixture.cjs'), log = join(root, 'starts.log'), schema = join(root, 'tool-name')
  writeFileSync(script, fixture)
  writeFileSync(schema, 'privateFixtureTool')
  const managed: ManagedMcp = {
    servers: [{ key: 'fixture', transport: 'stdio', command: 'node', args: [script, log, schema], env: {}, headers: {} }],
    env: {}
  }
  const profile = JSON.stringify({ rootPath: root, servers: ['fixture'], lazyServers: ['fixture'] })
  const plan = projectMcpProfile('claude', root, managed, [], false, profile)
  const launch = catalog.prepare(plan, ['account'], relay)
  return { log: () => readFileSync(log, 'utf8'), schema, profile, managed, plan, launch }
}

async function connect(launch: ManagedMcp, params = { protocolVersion: '1', dynamic: false }) {
  const server = launch.servers[0]
  const child = spawn(server.command!, server.args, { env: { ...process.env, ...launch.env }, windowsHide: true })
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
  send({ id: 1, method: 'initialize', params })
  expect((await read()).result.protocolVersion).toBe(params.protocolVersion)
  send({ method: 'notifications/initialized' })
  send({ id: 2, method: 'tools/list' })
  const name = (await read()).result.tools[0].name
  return { send, read, end, name }
}

describe('opt-in lazy managed MCP discovery', () => {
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
