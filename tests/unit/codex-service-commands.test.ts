import { it, expect, vi } from 'vitest'
import { codexIntegrationList, codexFast, codexGoal, codexPlugins, pluginCatalog } from '../../electron/main/services/conversation/codex-service-commands'
import type { AgentRpcPeer } from '../../electron/main/services/conversation/rpc-peer'

function peer(response: unknown) {
  return { request: vi.fn(async () => response) } as unknown as AgentRpcPeer
}

it('reads and writes the typed goal on the correct thread', async () => {
  const rpc = peer({ goal: { objective: 'ship', threadId: 't', status: 'active' } })
  await codexGoal(rpc, 't', 'ship')
  expect(rpc.request).toHaveBeenCalledWith('thread/goal/set', { threadId: 't', objective: 'ship', status: 'active', origin: 'user' })
  expect((await codexGoal(rpc, 't', '')).text).toContain('ship')
  await expect(codexGoal(rpc, 'other', '')).rejects.toThrow('session')
  await expect(codexGoal(rpc, 't', 'different')).rejects.toThrow('confirm')
})

it('allows priority service only when advertised and leaves reasoning untouched', async () => {
  const rpc = peer({ data: [{ model: 'custom', serviceTiers: [{ id: 'priority' }] }] })
  await codexFast(rpc, 't', 'custom', 'on')
  expect(rpc.request).toHaveBeenLastCalledWith('thread/settings/update', { threadId: 't', serviceTier: 'priority' })
  await codexFast(rpc, 't', 'custom', 'off')
  expect(rpc.request).toHaveBeenLastCalledWith('thread/settings/update', { threadId: 't', serviceTier: null })
  await expect(codexFast(rpc, 't', 'other', 'on')).rejects.toThrow('priority')
})

it('surfaces reconciliation failures and pending app sign-in', async () => {
  expect((await codexPlugins(peer({ failedRemotePluginIds: ['failed'] }), 'reconcile', '/project')).text).toBe('failed')
  expect((await codexPlugins(peer({ appsNeedingAuth: [{ name: 'review' }], marketplaces: [{ name: 'remote', plugins: [{ id: 'foo', name: 'foo' }] }] }), 'install foo', '/project')).text).toBe('review')
})

it('pauses and resumes without replacing the current objective and checks confirmation', async () => {
  const rpc = peer({ goal: { objective: 'ship', threadId: 't', status: 'paused' } })
  await codexGoal(rpc, 't', 'pause')
  expect(rpc.request).toHaveBeenLastCalledWith('thread/goal/set', { threadId: 't', status: 'paused', origin: 'user' })
  await expect(codexGoal(rpc, 't', 'resume')).rejects.toThrow('confirm')
  await expect(codexGoal(peer({ goal: { objective: 'ship', threadId: 't', status: 'active' } }), 't', 'resume')).resolves.toMatchObject({ title: 'Goal resumed' })
  await expect(codexGoal(peer({ cleared: true }), 't', 'clear')).resolves.toMatchObject({ title: 'Goal cleared' })
})

it('uses a later model page and restores the prior tier even after repeated requests', async () => {
  const request = vi.fn(async (method: string, params: { cursor?: string }) => {
    if (method !== 'model/list') return {}
    return params.cursor ? { data: [{ model: 'other', serviceTiers: [{ id: 'priority' }] }] }
      : { data: [], nextCursor: 'later' }
  })
  const rpc = { request } as unknown as AgentRpcPeer
  const state = { tier: 'custom', effort: 'high' }
  expect((await codexFast(rpc, 't', 'other', '', state)).codexFast).toEqual({ ...state, offered: true })
  await codexFast(rpc, 't', 'other', 'on', state)
  await codexFast(rpc, 't', 'other', 'on', state)
  await codexFast(rpc, 't', 'other', 'off', state)
  expect(request).toHaveBeenLastCalledWith('thread/settings/update', { threadId: 't', serviceTier: 'custom' })
  expect(state).toEqual({ tier: 'custom', effort: 'high' })
})

it('rejects repeated cursors without changing the tier', async () => {
  const rpc = peer({ data: [], nextCursor: 'loop' })
  await expect(codexFast(rpc, 't', '', 'on')).rejects.toThrow('pagination')
  expect(rpc.request).toHaveBeenCalledTimes(2)
})

it('validates budgets and exposes actual progress without changing the objective', async () => {
  const rpc = peer({ goal: { threadId: 't', status: 'active', objective: 'pause', tokenBudget: 120, tokensUsed: 34 } })
  for (const input of ['budget -1', 'budget', 'budget 0', 'budget 4.5', 'budget 1e4']) {
    await expect(codexGoal(rpc, 't', input)).rejects.toThrow('budget')
  }
  expect(rpc.request).not.toHaveBeenCalled()
  await codexGoal(rpc, 't', 'set pause')
  await codexGoal(rpc, 't', 'budget 120')
  expect(rpc.request).toHaveBeenLastCalledWith('thread/goal/set', { threadId: 't', tokenBudget: 120, origin: 'user' })
  expect((await codexGoal(rpc, 't', '')).codexGoal).toMatchObject({ tokensUsed: 34, tokenBudget: 120, objective: 'pause' })
  await expect(codexGoal(rpc, 't', 'budget clear')).rejects.toThrow('confirm')
})

it('does not offer ambiguous or restricted plugin installs or return raw marketplace details', () => {
  const plugins = pluginCatalog({ marketplaces: [{ name: 'sample', path: '/private', plugins: [
    { id: '1', name: 'a', installed: true, enabled: true },
    { id: '2', name: 'b', mustShowInstallationInterstitial: true },
    { id: '3', name: 'c', availability: 'UNAVAILABLE' },
    { id: '4', name: 'd' }, { id: '5', name: 'd' }, { id: '6', name: 'e', availability: 'AVAILABLE' }
  ] }] })
  expect(plugins.filter(p => p.canInstall).map(p => p.id)).toEqual(['6'])
  expect(JSON.stringify(plugins)).not.toContain('/private')
})

it.each(['apps', 'experimental', 'mcp'])('reads every %s page without exposing schemas', async name => {
  const rpc = { request: vi.fn().mockResolvedValueOnce({ data: [{ name: 'one', tools: { hidden: 'private' } }], nextCursor: 'next' })
    .mockResolvedValueOnce({ data: [{ name: 'two' }], nextCursor: null }) } as unknown as AgentRpcPeer
  const panel = await codexIntegrationList(rpc, name, 't', () => true)
  expect(panel.rows?.map(item => item.label)).toEqual(['one', 'two'])
  expect(JSON.stringify(panel)).not.toContain('private')
  expect(rpc.request).toHaveBeenLastCalledWith(expect.any(String), { threadId: 't', limit: 100, cursor: 'next' }, expect.any(Number))
  await expect(codexIntegrationList(rpc, name, 't', () => false)).rejects.toThrow('incomplete')
  expect(rpc.request).toHaveBeenCalledTimes(2)
})

it('rechecks the marketplace for typed installs and blocks a policy change before mutation', async () => {
  const entry = { name: 'alpha', id: 'alpha@local' }
  const market = { path: '/local/catalog.json', name: 'local' }
  const rpc = peer({ marketplaces: [{ ...market, plugins: [entry] }] })
  await codexPlugins(rpc, 'install alpha', '/project')
  expect(rpc.request).toHaveBeenLastCalledWith('plugin/install', { pluginName: 'alpha', marketplacePath: market.path, installAttemptId: expect.any(String) }, 60000)
  const blocked = peer({ marketplaces: [{ ...market, plugins: [{ ...entry, availability: 'DISABLED_BY_ADMIN' }] }] })
  await expect(codexPlugins(blocked, 'install alpha', '/project')).rejects.toThrow('unavailable')
  await expect(codexPlugins(blocked, 'reconcile extra', '/project')).rejects.toThrow('Use /plugins')
  expect(blocked.request).toHaveBeenCalledTimes(1)
})
