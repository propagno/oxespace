import { codexModelPages, codexCatalogPages } from './codex-model-list'
import type { ThreadCommandResult } from '../../../../shared/types/thread'
import type { AgentRpcPeer } from './rpc-peer'
import { record, text, parseCodexPluginsCommand, formatCodexCommandPanel } from './codex-conversation-helpers'
import { randomUUID } from 'node:crypto'

function entries(value: unknown): unknown[] { return Array.isArray(value) ? value : [] }

// Discard verbose MCP tool schemas before requesting the next page.
export async function codexIntegrationList(rpc: AgentRpcPeer, name: string, threadId: string, active: () => boolean): Promise<ThreadCommandResult> {
  const method = name === 'mcp' ? 'mcpServerStatus/list' : name === 'apps' ? 'app/list' : 'experimentalFeature/list'
  const panel = formatCodexCommandPanel(name, {})
  const rows: NonNullable<ThreadCommandResult['rows']> = []
  for await (const data of codexCatalogPages(rpc, method, { threadId, limit: 100 }, name === 'mcp' ? 60000 : 15000, active)) {
    for (const row of formatCodexCommandPanel(name, { data }).rows ?? []) {
      rows.push({ label: row.label.slice(0, 160), detail: row.detail?.slice(0, 500) })
    }
  }
  return { ...panel, rows }
}

export async function codexGoal(rpc: AgentRpcPeer, threadId: string, input: string): Promise<ThreadCommandResult> {
  const raw = input.trim()
  if (/^budget(?:\s|$)/.test(raw)) {
    const amount = raw.slice(6).trim()
    if (amount !== 'clear' && !/^[1-9]\d{0,14}$/.test(amount)) throw Error('Use /goal budget <tokens> or /goal budget clear')
    const tokenBudget = amount === 'clear' ? null : Number(amount)
    const result = record(await rpc.request('thread/goal/set', { threadId, tokenBudget, origin: 'user' }))
    const goal = record(result.goal)
    if (goal.threadId !== threadId || !text(goal.objective) || goal.tokenBudget !== tokenBudget) throw Error('Codex did not confirm the goal budget')
    return { kind: 'applied', title: tokenBudget === null ? 'Budget cleared' : 'Budget updated' }
  }
  const explicit = /^set(?:\s|$)/.test(raw)
  const value = explicit ? raw.slice(3).trim() : raw
  if (explicit && !value) throw Error('Enter a goal')
  if (!explicit && value === 'clear') {
    const response = record(await rpc.request('thread/goal/clear', { threadId }))
    if (typeof response.cleared !== 'boolean') throw Error('Codex did not confirm the goal change')
    return { kind: 'applied', title: response.cleared ? 'Goal cleared' : 'No active goal' }
  }
  if (!explicit && (value === 'pause' || value === 'resume')) {
    const status = value === 'pause' ? 'paused' : 'active'
    const result = record(await rpc.request('thread/goal/set', { threadId, status, origin: 'user' }))
    const goal = record(result.goal)
    if (goal.threadId !== threadId || goal.status !== status || !text(goal.objective)) throw Error('Codex did not confirm the goal state. Check /goal before retrying.')
    return { kind: 'applied', title: status === 'paused' ? 'Goal paused' : 'Goal resumed' }
  }
  const response = record(value
    ? await rpc.request('thread/goal/set', { threadId, objective: value, origin: 'user', status: 'active' })
    : await rpc.request('thread/goal/get', { threadId }))
  const goal = record(response.goal)
  if (goal.threadId && goal.threadId !== threadId) throw Error('Unexpected Codex goal session')
  const objective = text(goal.objective) || text(response.goal)
  if (value) {
    if (objective !== value || (goal.status && goal.status !== 'active')) throw Error('Codex did not confirm the requested goal. Check /goal before retrying.')
    return { kind: 'applied', title: 'Goal updated' }
  }
  if (response.goal != null && !objective) throw Error('Unrecognized Codex goal')
  const status = text(goal.status)
  return { kind: 'panel', title: 'Conversation goal', codexGoal: objective ? {
    objective, status,
    tokensUsed: typeof goal.tokensUsed === 'number' ? goal.tokensUsed : undefined,
    timeUsedSeconds: typeof goal.timeUsedSeconds === 'number' ? goal.timeUsedSeconds : undefined,
    tokenBudget: typeof goal.tokenBudget === 'number' ? goal.tokenBudget : null
  } : null, text: objective
    ? [objective, status, typeof goal.tokenBudget === 'number' ? (goal.tokensUsed ?? 0) + ' / ' + goal.tokenBudget + ' tokens' : ''].filter(Boolean).join('\n')
    : 'No active goal.' }
}

export interface CodexSpeed { tier: string | null; previous?: string | null; effort?: string }

export async function codexFast(rpc: AgentRpcPeer, threadId: string, model: string, argument: string, state: CodexSpeed = { tier: null }): Promise<ThreadCommandResult> {
  if (argument && !/^(on|off)$/i.test(argument)) throw Error('Use /fast on or /fast off')
  const on = argument.toLowerCase() === 'on'
  if (on || !argument) {
    const selected = (await codexModelPages(rpc)).find(item => model ? item.model === model || item.id === model : item.isDefault)
    const offered = entries(selected?.serviceTiers).some(tier => record(tier).id === 'priority')
    if (!argument) return { kind: 'panel', title: 'Fast mode', codexFast: { tier: state.tier, offered, effort: state.effort },
      text: 'Priority service can increase usage. Reasoning effort stays unchanged.' }
    if (!offered) throw Error('Codex did not offer priority service for this model and account.')
  }
  const prior = state.tier
  const serviceTier = on ? 'priority' : prior === 'priority' ? state.previous ?? null : prior
  await rpc.request('thread/settings/update', { threadId, serviceTier })
  if (on && prior !== 'priority') state.previous = prior
  if (!on) delete state.previous
  state.tier = serviceTier
  return { kind: 'applied', title: on ? 'Priority service enabled' : 'Service tier restored' }
}

export function pluginCatalog(response: Record<string, unknown>): NonNullable<ThreadCommandResult['codexPlugins']> {
  const plugins: NonNullable<ThreadCommandResult['codexPlugins']> = []
  const counts = new Map<string, number>()
  for (const market of entries(response.marketplaces).map(record)) {
    for (const plugin of entries(market.plugins).map(record)) {
      const name = text(plugin.name), id = text(plugin.id)
      if (!name || !id || name.length > 200 || id.length > 200) continue
      if (plugins.length >= 2000) throw Error('Plugin list exceeds the catalog limit')
      counts.set(name, (counts.get(name) ?? 0) + 1)
      const available = (!plugin.availability || plugin.availability === 'AVAILABLE' || plugin.availability === 'ENABLED') &&
        plugin.installPolicy !== 'NOT_AVAILABLE' && !plugin.mustShowInstallationInterstitial && !plugin.disabledReason
      plugins.push({ name, id, marketplace: text(market.name).slice(0, 150), installed: plugin.installed === true,
        enabled: plugin.enabled === true, canInstall: !plugin.installed && available && /^[a-z0-9][a-z0-9._:/@-]{0,199}$/i.test(name),
        version: (text(plugin.localVersion) || text(plugin.version)).slice(0, 100) || undefined,
        reason: text(plugin.disabledReason).slice(0, 256) || (!available ? 'Check provider requirements' : undefined) })
    }
  }
  for (const plugin of plugins) if (counts.get(plugin.name)! > 1 && !plugin.installed) {
    plugin.canInstall = false
    plugin.reason = 'Select a marketplace in the CLI'
  }
  return plugins
}

export async function codexPlugins(rpc: AgentRpcPeer, argument: string, rootPath: string): Promise<ThreadCommandResult> {
  const parsed = parseCodexPluginsCommand(argument)
  if (parsed.action === 'install') {
    // Do not trust a cached UI entry or accept marketplace paths from the renderer.
    const list = record(await rpc.request('plugin/list', { cwds: [rootPath] }, 60_000))
    const plugin = pluginCatalog(list).find(item => item.name === parsed.value)
    if (!plugin?.canInstall || entries(list.marketplaceLoadErrors).length) throw Error('Plugin unavailable or ambiguous. Refresh /plugins.')
    const market = entries(list.marketplaces).map(record).find(entry =>
      entries(entry.plugins).some(item => record(item).id === plugin.id && record(item).name === plugin.name))
    if (!market || !text(market.name)) throw Error('Plugin marketplace unavailable')
    const source = text(market.path) ? { marketplacePath: text(market.path) } : { remoteMarketplaceName: text(market.name) }
    const result = record(await rpc.request('plugin/install', { ...source, pluginName: parsed.value, installAttemptId: randomUUID() }, 60_000))
    const apps = entries(result.appsNeedingAuth)
    if (apps.length) return { kind: 'panel', title: 'Plugin installed · sign-in required',
      text: apps.map(app => text(record(app).name) || text(record(app).id) || text(app) || 'App').join('\n') }
    return { kind: 'applied', title: 'Plugin installed' }
  }
  if (parsed.action === 'uninstall') {
    await rpc.request('plugin/uninstall', { pluginId: parsed.value }, 60_000)
    return { kind: 'applied', title: 'Plugin uninstalled' }
  }
  const result = record(await rpc.request('plugin/reconcile', { reason: 'Requested from OXESpace Thread' }, 60_000))
  const failed = [...new Set([...entries(result.failedRemotePluginIds), ...entries(result.failedMaterializationRemotePluginIds)])]
  return failed.length ? { kind: 'panel', title: 'Plugin reconciliation incomplete', text: failed.map(text).join('\n') }
    : { kind: 'applied', title: 'Plugins reconciled' }
}
