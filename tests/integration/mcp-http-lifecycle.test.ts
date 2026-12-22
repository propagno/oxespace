import { afterEach, expect, it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { McpManager } from '../../electron/main/services/mcp.service'
import { createMcpHttpClient } from '../../electron/main/services/mcp-http-transport'

vi.mock('../../electron/main/services/mcp-http-transport', async load => ({
  ...await load<typeof import('../../electron/main/services/mcp-http-transport')>(),
  createMcpHttpClient: vi.fn()
}))

const idle = 15 * 60_000
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

it('shares a trusted runtime within a server, accounts for overlapping HTTP calls and never resurrects stopped sessions', async () => {
  const db = openInMemoryDatabase()
  const manager = new McpManager(db)
  const create = (name: string) => manager.create({
    workspaceId: null, name, transport: 'http', trusted: true, enabled: true,
    config: { transport: 'http', url: 'https://fixture.example/mcp', headers: {} }
  }).id
  const a = create('first')
  const b = create('second')
  const waiting: { resolve: (value: unknown) => void; reject: (error: Error) => void }[] = []
  const client = () => ({
    connect: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    request: vi.fn((method: string) => method === 'tools/list'
      ? Promise.resolve({ tools: [] })
      : new Promise((resolve, reject) => waiting.push({ resolve, reject })))
  })
  const first = client()
  const second = client()
  vi.mocked(createMcpHttpClient)
    .mockReturnValueOnce(first as unknown as ReturnType<typeof createMcpHttpClient>)
    .mockReturnValueOnce(second as unknown as ReturnType<typeof createMcpHttpClient>)
  const call = (serverId: string) => manager.callTool({ serverId, toolName: 'read', arguments: {} })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    await manager.start(a)
    await manager.start(b)
    const left = call(a)
    const right = call(a)
    const other = call(b)
    await vi.advanceTimersByTimeAsync(0)
    expect(waiting).toHaveLength(3)
    expect(createMcpHttpClient).toHaveBeenCalledTimes(2)
    expect(first.connect).toHaveBeenCalledTimes(1)
    manager.stopRuntime(b)
    waiting[2].resolve({})
    await other
    expect(second.close).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    waiting[0].resolve({})
    await left
    await vi.advanceTimersByTimeAsync(idle + 1000)
    expect(first.close).not.toHaveBeenCalled()
    waiting[1].reject(new Error('fixture failure'))
    await expect(right).rejects.toThrow('fixture failure')
    await vi.advanceTimersByTimeAsync(idle - 1)
    expect(first.close).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(first.close).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    manager.stopRuntime(a)
    manager.stopRuntime(b)
    db.close()
  }
})
