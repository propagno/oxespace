import { expect, it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { McpManager } from '../../electron/main/services/mcp.service'

it('bounds cold probes, promotes a joined call and never starts a revoked or stopped server', async () => {
  const db = openInMemoryDatabase()
  const starts: string[] = []
  const release: (() => void)[] = []
  const requests: string[] = []
  const closed: string[] = []
  const manager = new McpManager(db, {
    fetchImpl: async (url, init) => {
      const name = new URL(url).pathname.slice(1)
      if (init.method === 'DELETE') {
        closed.push(name)
        return new Response(null, { status: 204 })
      }
      const { method, id } = JSON.parse(String(init.body))
      if (method === 'initialize') {
        starts.push(name)
        await new Promise<void>(resolve => release.push(resolve))
        return Response.json({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18' } },
          { headers: { 'Mcp-Session-Id': name } })
      }
      if (method === 'notifications/initialized') return new Response(null, { status: 202 })
      requests.push(name + ':' + method)
      return Response.json({ jsonrpc: '2.0', id, result: method === 'tools/list' ? { tools: [] } : {} })
    }
  })
  const create = (name: string) => manager.create({
    workspaceId: null, name, transport: 'http', trusted: true, enabled: true,
    config: { transport: 'http', url: 'https://fixture.example/' + name, headers: {} }
  }).id
  try {
    const ids = ['a', 'b', 'revoked', 'joined', 'next', 'stopped'].map(create)
    const probes = ids.map(id => manager.test(id))
    await vi.waitFor(() => expect(starts).toEqual(['a', 'b']))
    const call = () => manager.callTool({ serverId: ids[3], toolName: 'read', arguments: {} })
    const joined = Promise.all([call(), call()])
    await vi.waitFor(() => expect(starts).toEqual(['a', 'b', 'joined']))
    manager.update({ id: ids[2], trusted: false })
    manager.stopRuntime(ids[5])
    release[2]()
    await joined
    expect(requests).toEqual(['joined:tools/list', 'joined:tools/call', 'joined:tools/call'])
    expect(closed).toEqual([])
    release[0]()
    await vi.waitFor(() => expect(starts).toEqual(['a', 'b', 'joined', 'next']))
    release[1]()
    release[3]()
    const results = await Promise.all(probes)
    expect(results.map(item => item.health)).toEqual(['healthy', 'healthy', 'unhealthy', 'healthy', 'healthy', 'unhealthy'])
    expect(closed.sort()).toEqual(['a', 'b', 'next'])
    expect(starts).toHaveLength(4)
    manager.stopAll()
    await vi.waitFor(() => expect(closed.at(-1)).toBe('joined'))
  } finally {
    manager.stopAll()
    for (const resolve of release) resolve()
    db.close()
  }
})

it('serializes remote handshakes by endpoint without sharing credentials, tools or cancellation', async () => {
  const db = openInMemoryDatabase()
  const starts: string[] = []
  const calls: string[] = []
  let release!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const manager = new McpManager(db, {
    fetchImpl: async (_url, init) => {
      const owner = new Headers(init.headers).get('x-owner')!
      if (init.method === 'DELETE') return new Response(null, { status: 204 })
      const { method, id } = JSON.parse(String(init.body))
      if (method === 'initialize') {
        starts.push(owner)
        if (owner === 'first') await held
        return Response.json({ jsonrpc: '2.0', id, result: { protocolVersion: '2025-06-18' } },
          { headers: { 'Mcp-Session-Id': owner } })
      }
      if (method === 'notifications/initialized') return new Response(null, { status: 202 })
      calls.push(owner)
      return Response.json({ jsonrpc: '2.0', id, result: { tools: [{ name: owner, inputSchema: { type: 'object' } }] } })
    }
  })
  const create = (name: string, path = 'shared') => manager.create({
    workspaceId: null, name, transport: 'http', trusted: true, enabled: true,
    config: { transport: 'http', url: 'https://fixture.example/' + path + '?id=' + name, headers: { 'x-owner': name } }
  }).id
  const first = create('first'), second = create('second'), revoked = create('revoked'), other = create('other', 'independent')
  try {
    const active = manager.start(first)
    const queued = manager.start(second)
    const stopped = manager.test(revoked)
    const bypass = manager.start(other)
    await bypass
    expect(starts.sort()).toEqual(['first', 'other'])
    manager.update({ id: revoked, trusted: false })
    expect((await stopped).health).toBe('unhealthy')
    release()
    expect((await active).map(tool => tool.name)).toEqual(['first'])
    expect((await queued).map(tool => tool.name)).toEqual(['second'])
    expect(calls).toEqual(['other', 'first', 'second'])
  } finally {
    release()
    manager.stopAll()
    db.close()
  }
})

it('keeps legacy SSE retries inside the destination queue and aborts them on revocation', async () => {
  const db = openInMemoryDatabase()
  const starts: string[] = []
  const aborted = vi.fn()
  const cancelled = vi.fn()
  const manager = new McpManager(db, {
    fetchImpl: async (url, init) => {
      const owner = new URL(url).searchParams.get('owner')!
      starts.push(owner)
      if (starts.filter(item => item === owner).length === 1) return new Response(null, { status: 503 })
      if (owner === 'a') {
        return new Promise<Response>((_, reject) => {
          init.signal!.addEventListener('abort', () => {
            aborted()
            reject(new Error('stopped'))
          }, { once: true })
        })
      }
      return new Response(new ReadableStream({ cancel: cancelled }), { status: 403 })
    }
  })
  const create = (name: string, path = 'same') => manager.create({
    workspaceId: null, name, transport: 'sse', trusted: true, enabled: true,
    config: { transport: 'sse', url: 'https://fixture.example/' + path + '?owner=' + name, headers: {} }
  }).id
  try {
    const a = create('a'), b = create('b'), c = create('c', 'other')
    const first = manager.test(a)
    const duplicate = manager.test(a)
    await vi.waitFor(() => expect(starts).toEqual(['a', 'a']))
    const waiting = manager.test(b)
    expect((await manager.test(c)).health).toBe('needs-auth')
    expect(starts).toEqual(['a', 'a', 'c', 'c'])
    manager.update({ id: a, trusted: false })
    expect(aborted).toHaveBeenCalledOnce()
    expect((await Promise.all([first, duplicate])).map(s => s.health)).toEqual(['unhealthy', 'unhealthy'])
    expect((await waiting).health).toBe('needs-auth')
    expect(starts).toEqual(['a', 'a', 'c', 'c', 'b', 'b'])
    expect(cancelled).toHaveBeenCalledTimes(2)
  } finally {
    manager.stopAll()
    db.close()
  }
})
