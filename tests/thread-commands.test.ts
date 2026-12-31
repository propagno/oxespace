import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ThreadCommandService } from '../electron/main/services/conversation/thread-commands'
import { setPolicyStore } from '../electron/main/services/policy'
import { PolicyStore } from '../electron/main/services/policy/policy-store'
import type { ConversationThread } from '../shared/types/thread'
import type { ConversationTransport } from '../electron/main/services/conversation/codex-conversation'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => {
  const target = resolve(root)
  if (dirname(target) !== resolve(tmpdir()) || !basename(target).startsWith('oxe-thread-commands-')) throw Error('Invalid fixture cleanup path')
  return rm(target, { recursive: true, force: true })
})) })
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'oxe-thread-commands-')); roots.push(root)
  const home = join(root, 'home'), project = join(root, 'repo')
  await mkdir(join(project, '.git'), { recursive: true }); await mkdir(home)
  const thread = { id: 'thread', workspaceId: 'ws', projectId: 'project', rootPath: project, provider: 'claude' } as ConversationThread
  const file = async (path: string, text: string) => { await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, text) }
  return { home, project, thread, file }
}
const markdown = (name: string, body: string, metadata = '') => `---\nname: ${name}\ndescription: Run ${name}\n${metadata}---\n${body}`
function nativeFixture() {
  const requests: { method: string; params: unknown }[] = []
  const transports: ConversationTransport[] = []
  const factory = () => {
    let receive: (chunk: Uint8Array) => void = () => {}
    const transport: ConversationTransport = { onData: listener => { receive = listener }, onClose: () => {}, close: vi.fn(async () => {}), write: line => {
      const message = JSON.parse(line); requests.push(message)
      if (message.id === undefined) return
      const result = message.method === 'skills/list' ? { data: [{ skills: [
        { name: 'oxe-plan', description: 'Plan a change', path: '/native/oxe-plan/SKILL.md', enabled: true },
        { name: 'disabled', description: 'Hidden', path: '/native/disabled/SKILL.md', enabled: false }
      ] }] } : {}
      queueMicrotask(() => receive(Buffer.from(JSON.stringify({ id: message.id, result }) + '\n')))
    } }
    transports.push(transport); return transport
  }
  return { factory, requests, transports }
}
function claudeFixture() {
  const transports: ConversationTransport[] = []
  const factory = vi.fn((_command?: string, _cwd?: string) => {
    let receive: (chunk: Uint8Array) => void = () => {}
    const transport: ConversationTransport = { onData: listener => { receive = listener }, onClose: () => {}, close: vi.fn(async () => {}), write: line => {
      const message = JSON.parse(line)
      expect(message.type).toBe('control_request')
      expect(message.request.subtype).toBe('initialize')
      queueMicrotask(() => receive(Buffer.from(JSON.stringify({ type: 'control_response', response: { request_id: message.request_id, subtype: 'success', response: {
        commands: [{ name: 'oxe-plan', description: 'Native project command', argumentHint: '<focus>' }, { name: 'test:review', description: 'Plugin' }, { name: 'model', description: 'Change model' }, { name: 'clear', description: 'Clear native context', aliases: ['new', 'reset'] }],
        account: { secret: 'never cross IPC' }, models: [{ value: 'internal' }]
      } } }) + '\n')))
    } }; transports.push(transport); return transport
  })
  return { factory, transports }
}

describe('Thread command catalog and dispatch', () => {
  it.runIf(process.env.OXE_COMMAND_BENCH === '1')('measures a warm 512-entry session catalog', async () => {
    const f = await fixture()
    const service = new ThreadCommandService(() => 'agy', { home: f.home })
    const thread = { ...f.thread, provider: 'antigravity' as const }
    const names = Array.from({ length: 512 }, (_, i) => 'task' + i)
    service.bindSession(thread.id, () => names)
    const policy = new PolicyStore({ userData: f.home, managed: join(f.home, 'managed.json') })
    setPolicyStore(policy)
    try {
      const times: number[] = []
      for (let i = 0; i < 35; i++) {
        const start = performance.now()
        const catalog = await service.list(thread)
        if (i >= 5) times.push(performance.now() - start)
        expect(catalog.commands.filter(c => c.name.startsWith('task') && /^task[0-9]+$/.test(c.name))).toHaveLength(512)
      }
      times.sort((a, b) => a - b)
      console.info('Catalog ms', JSON.stringify({ p50: times[14], p95: times[28], times }))
    } finally { setPolicyStore(null); await service.stop() }
  }, 30_000)

  it('applies one project policy to every local skill without leaking decisions across roots', async () => {
    const f = await fixture()
    const other = await fixture()
    const policy = new PolicyStore({ userData: f.home, managed: join(f.home, 'managed.json') })
    const load = vi.spyOn(policy, 'load')
    const service = new ThreadCommandService(() => 'agy', { home: f.home })
    const thread = { ...f.thread, provider: 'antigravity' as const }
    await f.file(join(f.home, '.oxe/skills/check-a.md'), markdown('check-a', 'Review A'))
    await f.file(join(f.home, '.oxe/skills/check-b.md'), markdown('check-b', 'Review B'))
    await f.file(join(f.project, '.oxespace/policy.json'), JSON.stringify({
      organization: 'Example', rules: [{ effect: 'deny', action: 'integration.use', resource: 'skill:check-*' }]
    }))
    setPolicyStore(policy)
    try {
      const first = await service.list(thread)
      expect(first.commands.filter(c => c.name.startsWith('check-')).map(c => c.execution))
        .toEqual(['unavailable', 'unavailable'])
      expect(load).toHaveBeenCalledTimes(1)
      await expect(service.prepare({ ...thread, rootPath: other.project }, '/check-a')).resolves.toEqual({ text: 'Review A' })
      expect(load).toHaveBeenCalledTimes(2)
    } finally { setPolicyStore(null); await service.stop() }
  })

  it('reads policy once per synchronous list, then rechecks it before dispatch', async () => {
    const f = await fixture()
    const policy = new PolicyStore({ userData: f.home, managed: join(f.home, 'managed.json') })
    const load = vi.spyOn(policy, 'load')
    const service = new ThreadCommandService(() => 'agy', { home: f.home })
    const thread = { ...f.thread, provider: 'antigravity' as const }
    service.bindSession(thread.id, () => ['alpha', 'beta', 'gamma'])
    setPolicyStore(policy)
    try {
      expect((await service.list(thread)).commands.some(c => c.name === 'alpha')).toBe(true)
      expect(load).toHaveBeenCalledTimes(1)
      await f.file(join(f.project, '.oxespace/policy.json'), JSON.stringify({
        organization: 'Acme', rules: [{ effect: 'deny', action: 'integration.use', resource: 'skill:alpha' }]
      }))
      await expect(service.prepare(thread, '/alpha')).rejects.toThrow('Unknown command')
      expect(await service.prepare(thread, '/beta')).toEqual({ text: '/beta' })
      expect(load).toHaveBeenCalledTimes(3)
    } finally { setPolicyStore(null); await service.stop() }
  })

  it('lists a skill the policy blocks as unavailable, with the reason, and refuses to send it', async () => {
    const f = await fixture()
    await f.file(join(f.project, '.oxe/skills/deploy.md'), markdown('deploy', 'Deploy now'))
    await f.file(join(f.project, '.oxe/skills/review.md'), markdown('review', 'Review'))
    await f.file(join(f.project, '.oxespace/policy.json'), JSON.stringify({ organization: 'Acme', rules: [{ effect: 'deny', action: 'integration.use', resource: 'skill:deploy' }] }))
    setPolicyStore(new PolicyStore({ userData: f.home, managed: join(f.home, 'managed.json') }))
    try {
      const service = new ThreadCommandService(() => 'claude', { home: f.home, claudeTransport: claudeFixture().factory })
      const deploy = (await service.list(f.thread)).commands.find(command => command.name === 'deploy')
      expect(deploy).toMatchObject({ execution: 'unavailable', unavailableReason: 'The skill "deploy" is blocked by Acme policy.' })
      await expect(service.prepare(f.thread, '/deploy')).rejects.toThrow('blocked by Acme policy')
      expect(await service.prepare(f.thread, '/review')).toEqual({ text: 'Review' })
    } finally { setPolicyStore(null) }
  })
  it('discovers commands, plugins and aliases from the installed Claude CLI without prompting a model', async () => {
    const f = await fixture()
    const native = claudeFixture()
    const service = new ThreadCommandService(() => 'claude', { home: f.home, claudeTransport: native.factory })
    const nested = { ...f.thread, rootPath: join(f.project, 'nested') }; await mkdir(nested.rootPath)
    const catalog = await service.list(nested)
    expect(native.factory).toHaveBeenCalledWith('claude', nested.rootPath)
    expect(catalog.commands.find(command => command.name === 'oxe-plan')).toMatchObject({ description: 'Native project command', source: 'claude', argumentHint: '<focus>' })
    expect(catalog.commands.map(command => command.name)).toEqual(expect.arrayContaining(['clear', 'compact', 'model', 'new', 'oxe-plan', 'reset', 'test:review', 'permissions', 'plugin', 'resume', 'login', 'delegations', 'delegation']))
    expect(JSON.stringify(catalog)).not.toContain('never cross IPC')
    expect(await service.prepare(nested, '/oxe-plan Review auth')).toEqual({ text: '/oxe-plan Review auth' })
    expect(await service.prepare(nested, '/model')).toEqual({ text: '/model' })
    await expect(service.prepare(nested, '/bundled-command')).rejects.toThrow('Unknown command')
    expect(native.transports.every(transport => vi.mocked(transport.close).mock.calls.length === 1)).toBe(true)
  })
  it('expands OXE skill arguments and isolates workspace overrides and provider compatibility', async () => {
    const f = await fixture(), second = join(f.home, 'second'); await mkdir(second)
    await f.file(join(f.home, '.oxe/skills/review.md'), markdown('review', 'User {{argument}}'))
    await f.file(join(f.project, '.oxe/skills/review.md'), markdown('review', 'Project {{argument}}'))
    await f.file(join(f.project, '.oxe/skills/codex-only.md'), markdown('codex-only', 'Codex only', 'agents: [codex]\n'))
    const service = new ThreadCommandService(() => 'claude', { home: f.home, claudeTransport: claudeFixture().factory })
    const inputs = await Promise.all([service.prepare(f.thread, '/review Auth'), service.prepare({ ...f.thread, rootPath: second }, '/review Other')])
    expect(inputs).toEqual([{ text: 'Project Auth' }, { text: 'User Other' }])
    expect((await service.list(f.thread)).commands.some(command => command.name === 'codex-only')).toBe(false)
    expect(await service.prepare(f.thread, 'Review /api/login')).toEqual({ text: 'Review /api/login' })
  })
  it('keeps native Codex skills and core commands in the Thread protocol', async () => {
    const f = await fixture(), native = nativeFixture(), thread = { ...f.thread, provider: 'codex' as const }
    const service = new ThreadCommandService(() => 'codex', { home: f.home, transport: native.factory })
    const catalog = await service.list(thread)
    expect(catalog.commands.map(command => command.name)).toEqual(expect.arrayContaining(['compact', 'model', 'oxe-plan', 'review', 'status', 'permissions', 'plan', 'plugins', 'fork', 'skills']))
    expect(catalog.commands.every(command => !('path' in command))).toBe(true)
    expect(await service.prepare(thread, '/oxe-plan Review auth')).toEqual({ text: '$oxe-plan Review auth', skill: { name: 'oxe-plan', path: '/native/oxe-plan/SKILL.md' } })
    expect(native.requests.map(request => request.method)).toEqual(['initialize', 'initialized', 'skills/list'])
    expect(native.requests[2].params).toEqual({ cwds: [f.project], forceReload: true })
    expect(native.transports.every(transport => vi.mocked(transport.close).mock.calls.length === 1)).toBe(true)
    for (const command of ['/model', '/status', '/review']) expect(await service.prepare(thread, command)).toEqual({ text: command })
    await expect(service.prepare(thread, '/unknown')).rejects.toThrow('Unknown command')
    await expect(service.prepare(thread, '/compact focus')).rejects.toThrow('does not take arguments')
  })
  it('reports discovery failures without hiding local OXE skills or turning unknown commands into prompts', async () => {
    const f = await fixture(), thread = { ...f.thread, provider: 'codex' as const }
    await f.file(join(f.home, '.oxe/skills/refactor.md'), markdown('refactor', 'Review changes'))
    const service = new ThreadCommandService(() => 'missing', { home: f.home, transport: () => { throw Error('Unavailable CLI') } })
    const catalog = await service.list(thread)
    expect(catalog.commands.map(command => command.name)).toEqual(expect.arrayContaining(['compact', 'model', 'refactor', 'review', 'status', 'permissions']))
    expect(catalog.warning).toContain('Could not load Codex skills')
    expect(await service.prepare(thread, '/refactor Auth')).toEqual({ text: 'Review changes\n\nAuth' })
    await expect(service.prepare(thread, '/unknown')).rejects.toThrow('Unknown command')
  })
  it('shares one native discovery across concurrent queries, reopenings and sends, with explicit refresh', async () => {
    const f = await fixture(), native = claudeFixture()
    const service = new ThreadCommandService(() => 'claude', { home: f.home, claudeTransport: native.factory })
    await Promise.all(Array.from({ length: 20 }, (_, index) => index % 2 ? service.list(f.thread) : service.prepare(f.thread, '/model')))
    expect(native.factory).toHaveBeenCalledTimes(1)
    await service.list({ ...f.thread, id: 'another-thread' })
    expect(native.factory).toHaveBeenCalledTimes(1)
    await service.list(f.thread, true)
    expect(native.factory).toHaveBeenCalledTimes(2)
    expect(native.transports.every(transport => vi.mocked(transport.close).mock.calls.length === 1)).toBe(true)
    await service.stop()
    await expect(service.list(f.thread)).rejects.toThrow('shutting down')
  })
  it('separates catalogs by executable and cwd while reading changed OXE prompts without spawning', async () => {
    const f = await fixture(), native = claudeFixture()
    let executable = 'claude'
    const service = new ThreadCommandService(() => executable, { home: f.home, claudeTransport: native.factory })
    const path = join(f.project, '.oxe/skills/custom.md')
    await f.file(path, markdown('custom', 'First {{argument}}'))
    expect(await service.prepare(f.thread, '/custom input')).toEqual({ text: 'First input' })
    await f.file(path, markdown('custom', 'Edited {{argument}}'))
    expect(await service.prepare(f.thread, '/custom input')).toEqual({ text: 'Edited input' })
    expect(native.factory).toHaveBeenCalledTimes(1)
    executable = 'changed-claude.exe'
    await service.list(f.thread)
    await service.list({ ...f.thread, rootPath: f.home })
    expect(native.factory).toHaveBeenCalledTimes(3)
    await service.stop()
  })
  it('backs off failed discovery instead of repeatedly opening processes, and retries on refresh', async () => {
    const f = await fixture(), factory = vi.fn(() => { throw Error('Unavailable') })
    const service = new ThreadCommandService(() => 'claude', { home: f.home, claudeTransport: factory })
    await Promise.all(Array.from({ length: 10 }, () => service.list(f.thread)))
    await service.prepare(f.thread, '/model')
    expect(factory).toHaveBeenCalledTimes(1)
    expect((await service.list(f.thread, true)).warning).toContain('Refresh commands')
    expect(factory).toHaveBeenCalledTimes(2)
    await service.stop()
  })
  it('retries expired catalogs and failure backoff while sharing refresh calls in flight', async () => {
    const f = await fixture(), native = claudeFixture()
    let now = Date.now(), unavailable = true
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const factory = vi.fn(() => { if (unavailable) throw Error('Unavailable'); return native.factory() })
    const service = new ThreadCommandService(() => 'claude', { home: f.home, claudeTransport: factory })
    try {
      await service.list(f.thread)
      unavailable = false
      now += 4999
      expect((await service.list(f.thread)).warning).toBeDefined()
      expect(factory).toHaveBeenCalledTimes(1)
      now += 2
      expect((await service.list(f.thread)).warning).toBeUndefined()
      expect(factory).toHaveBeenCalledTimes(2)
      now += 60001
      await Promise.all(Array.from({ length: 8 }, () => service.list(f.thread, true)))
      expect(factory).toHaveBeenCalledTimes(3)
    } finally { clock.mockRestore(); await service.stop() }
  })

  it('exposes Antigravity native workflows (/goal, /schedule, /browser, /grill-me, /teamwork, /learn, /boost) as conversation commands and desktop panels for /usage, /mcp, /plugins, /agents', async () => {
    const f = await fixture()
    const agyThread = { ...f.thread, provider: 'antigravity' as const }
    const service = new ThreadCommandService(() => 'agy', { home: f.home })
    const catalog = await service.list(agyThread)
    for (const wf of ['goal', 'schedule', 'browser', 'grill-me', 'teamwork', 'learn', 'boost']) {
      expect(catalog.commands.find(c => c.name === wf)).toMatchObject({ name: wf, execution: 'conversation' })
      expect(await service.prepare(agyThread, `/${wf} ship it`)).toEqual({ text: `/${wf} ship it` })
    }
    for (const desktop of ['usage', 'mcp', 'plugins', 'agents', 'mention', 'hooks', 'memory', 'doctor', 'worktree']) {
      expect(catalog.commands.find(c => c.name === desktop)?.execution).toBe('desktop')
    }
    await service.stop()
  })
})

it('isolates advertised commands and ignores stale cleanup after reconnect', async () => {
  const f = await fixture()
  const service = new ThreadCommandService(() => 'claude', { home: f.home, claudeTransport: claudeFixture().factory })
  const release = service.bindSession('thread', () => ['oldcommand'])
  const disconnect = service.bindSession('thread', () => ['newcommand', '../bad'])
  release()
  const names = async (id: string) => (await service.list({ ...f.thread, id })).commands.map(c => c.name)
  expect(await names('thread')).toContain('newcommand')
  expect(await names('thread')).not.toContain('oldcommand')
  expect(await names('other')).not.toContain('newcommand')
  disconnect()
  expect(await names('thread')).not.toContain('newcommand')
})
