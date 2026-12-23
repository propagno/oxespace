import { spawn } from 'node:child_process'
import http from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterEach, expect, it } from 'vitest'
import { collectToolPages, type McpToolPage } from '../../electron/main/services/mcp-tool-pages'
import { probeHttpServer } from '../../electron/main/services/mcp-http-probe'

const cleanup: Array<() => void> = []
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close() })
const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} }
const descriptor = (name: string) => ({ name, description: 'fixture', inputSchema: { type: 'object' } })
const json = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', result }))

it('collects an entire HTTP snapshot and refuses cyclic cursors or duplicate bindings', async () => {
  const pages: McpToolPage[] = [
    { tools: [descriptor('a')], nextCursor: 'page2' },
    { tools: [descriptor('b')], nextCursor: 'page3' },
    { tools: [descriptor('c')] }
  ]
  const queries: unknown[] = []
  const result = await probeHttpServer({ transport: 'http', url: 'https://fixture.invalid', headers: {} }, async (_, options) => {
    const { method, params } = JSON.parse(String(options.body))
    if (method === 'initialize') return json({ protocolVersion: '2025-06-18' })
    if (method === 'notifications/initialized') return json({})
    queries.push(params)
    return json(pages[queries.length - 1])
  })
  expect(queries).toEqual([{}, { cursor: 'page2' }, { cursor: 'page3' }])
  expect(result).toEqual({ status: 'healthy', tools: pages.flatMap(page => page.tools) })
  await expect(collectToolPages(async () => ({ tools: [], nextCursor: 'loop' }))).rejects.toThrow('repeated')
  await expect(collectToolPages(async () => pages[0])).rejects.toThrow('duplicate')
})

interface Reply { id: number; result?: McpToolPage; error?: { code: number } }
function start(port: number) {
  const child = spawn(process.execPath, [join(process.cwd(), 'resources/mcp-bridge/oxespace-mcp.cjs')], {
    env: { SystemRoot: process.env.SystemRoot, ELECTRON_RUN_AS_NODE: '1', OXESPACE_MCP_PORT: String(port),
      OXESPACE_WORKSPACE_ID: 'workspace', OXESPACE_MCP_TOKEN: 'fixture' }
  })
  const replies = new Map<number, Reply>()
  const lines = createInterface({ input: child.stdout })
  lines.on('line', line => { const reply = JSON.parse(line) as Reply; replies.set(reply.id, reply) })
  cleanup.push(() => { lines.close(); child.kill() })
  const send = (method: string, params: unknown, id?: number) =>
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n')
  const list = async (id: number, cursor?: string) => {
    send('tools/list', { _meta: meta, cursor }, id)
    await expect.poll(() => replies.has(id), { interval: 10, timeout: 5000 }).toBe(true)
    return replies.get(id)!
  }
  return { send, list, replies }
}

async function serve(handle: (req: http.IncomingMessage, res: http.ServerResponse, body: string) => void) {
  const server = http.createServer((req, res) => {
    let data = ''
    req.on('data', chunk => { data += chunk })
    req.on('end', () => handle(req, res, data))
  })
  cleanup.push(() => { server.close(); server.closeAllConnections() })
  return new Promise<number>(done => server.listen(0, '127.0.0.1', () => done((server.address() as { port: number }).port)))
}

it('binds cursors to the client and revalidates the grant on every page, including cache hits', async () => {
  const tools = Array.from({ length: 1000 }, (_, i) => descriptor('fixture_' + i))
  let etag = 'a'
  let hits = 0
  const port = await serve((_, res, body) => {
    const { params, id } = JSON.parse(body)
    const same = params.ifNoneMatch === etag
    if (same) hits++
    res.end(JSON.stringify({ id, result: same ? { notModified: true, etag } : { tools, etag } }))
  })
  const client = start(port)
  let seq = 1
  const first = (await client.list(seq++)).result!
  expect(first.nextCursor).toBeTruthy()
  const other = start(port)
  expect((await other.list(1, first.nextCursor)).error?.code).toBe(-32602)
  const all = await collectToolPages(async ({ cursor }) => cursor ? (await client.list(seq++, cursor)).result! : first)
  expect(all).toEqual(tools)
  expect(hits).toBe(7)
  etag = 'grant-revoked'
  expect((await client.list(seq++, first.nextCursor)).error?.code).toBe(-32602)
}, 20_000)

it('closes the matching HTTP call on stdio cancellation without retrying or replying to the cancelled ID', async () => {
  let started = 0
  let closed = false
  let correlated = false
  const port = await serve((req, res, body) => {
    started++
    correlated = req.headers['x-oxe-request-id'] === JSON.parse(body).id
    res.on('close', () => { closed = true })
  })
  const client = start(port)
  client.send('tools/call', { _meta: meta, name: 'oxespace_quality_check', arguments: {} }, 10)
  await expect.poll(() => started, { timeout: 5000 }).toBe(1)
  client.send('notifications/cancelled', { requestId: 10 })
  await expect.poll(() => closed).toBe(true)
  client.send('server/discover', { _meta: meta }, 11)
  await expect.poll(() => client.replies.has(11)).toBe(true)
  expect(correlated).toBe(true)
  expect(client.replies.has(10)).toBe(false)
  expect(started).toBe(1)
}, 10_000)
