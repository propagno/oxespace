/**
 * OXE_LIVE_AGENT_CONTINUITY=probe checks subscriptions and catalogs without a prompt.
 * OXE_LIVE_AGENT_CONTINUITY=1 also spends three turns. Run just this file, once:
 * npm run test:electron -- tests/live/agent-continuity.live.test.ts --maxWorkers=1
 */
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { it, vi } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { probeScope } from '../../electron/main/services/conversation/catalog-probes'
import { ClaudeConversationAdapter } from '../../electron/main/services/conversation/claude-conversation'
import { CodexConversationAdapter } from '../../electron/main/services/conversation/codex-conversation'
import { sideForkApprovalOverrides } from '../../electron/main/services/conversation/codex-side-fork'
import { findCustomAgent } from '../../electron/main/services/conversation/custom-agents.service'
import { NativeAccountService } from '../../electron/main/services/conversation/native-account.service'
import { OxeAgentsService } from '../../electron/main/services/conversation/oxe-agents.service'
import { AgentProcessTransport } from '../../electron/main/services/conversation/process-transport'
import { ThreadManager } from '../../electron/main/services/conversation/thread-manager'
import { ThreadModelService } from '../../electron/main/services/conversation/thread-models'
import type { AgentRuntimeChoice } from '../../shared/types/agent-runtime'
import type { ConversationThread } from '../../shared/types/thread'
import { removeTempDir } from '../helpers/removeTempDir'

// Redirect app discovery only. The CLIs retain native sign-in without credential copies.
const fixture = vi.hoisted(() => ({ home: '' }))
vi.mock('node:os', async original => ({ ...await original<typeof import('node:os')>(), homedir: () => fixture.home }))
vi.mock('electron', () => ({ app: { isPackaged: false, isReady: () => false, getLocale: () => 'en', getPath: () => fixture.home } }))

const mode = process.env.OXE_LIVE_AGENT_CONTINUITY
const projectId = 'oxeagent:qa-continuity'
const customAgentId = 'personal:qa-continuity'
const models = { codex: process.env.OXE_LIVE_CODEX_MODEL || '', claude: process.env.OXE_LIVE_CLAUDE_MODEL || '' }
type Provider = keyof typeof models

// Do not pass snapshots, account details, provider errors or text comparisons to the reporter.
class ContinuityFailure extends Error {}
function check(ok: unknown, label: string): asserts ok {
  if (!ok) throw new ContinuityFailure(label)
}

function redactedFailure(stage: string, error: unknown) {
  const detail = error instanceof ContinuityFailure ? ' (' + error.message + ')' : ''
  return Error(`Continuity failed during ${stage}${detail}`)
}

function transport(root: string, disabledServers: string[], command: string, args: string[], cwd: string) {
  check(cwd === root, 'Unexpected provider working directory')
  if (command === 'codex') {
    const settings = ['mcp_servers={}', 'plugins={}', 'web_search="disabled"', 'project_doc_max_bytes=0',
      'features.apps=false', 'features.shell_tool=false', 'features.unified_exec=false', 'features.hooks=false',
      'features.memories=false', 'features.multi_agent=false', 'features.computer_use=false', 'features.plugins=false', ...disabledServers]
    return new AgentProcessTransport(command, [...settings.flatMap(value => ['-c', value]), ...args], root)
  }
  check(command === 'claude', 'Unexpected provider')
  const restricted = [...args]
  if (args.includes('--print')) {
    const tools = args.indexOf('--tools')
    check(tools >= 0 && !args.includes('--allow-dangerously-skip-permissions'), 'Unsafe Claude arguments')
    restricted[tools + 1] = ''
    restricted.push('--disable-slash-commands')
    if (!args.includes('--strict-mcp-config')) restricted.push('--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}')
  }
  return new AgentProcessTransport(command, ['--setting-sources', 'project', ...restricted], root)
}

function checkScope(thread: ConversationThread, root: string) {
  check(thread.projectId === projectId && thread.workspaceId === projectId && thread.customAgentId === customAgentId
    && thread.rootPath === root && thread.accountId == null, 'Direct agent scope changed')
  check(thread.access === 'read-only' && !thread.networkAccess && !thread.hooksEnabled
    && thread.approvalPolicy === 'untrusted', 'Permission change')
}

async function switchTo(manager: ThreadManager, id: string, provider: Provider) {
  const target = { kind: 'direct', conversationId: id } as const
  const choice: AgentRuntimeChoice = { provider, accountRef: null, model: models[provider], ...(provider === 'codex' ? { effort: 'low' } : {}) }
  const preview = await manager.previewAgentSwitch(target, choice)
  check(preview.requiresConsent && preview.previewId && preview.disclosure.includes('conversation')
    && preview.context?.sourceCount, 'Missing cross-provider disclosure or context')
  let state = await manager.requestAgentSwitch({
    target, choice, expectedRevision: preview.revision, previewId: preview.previewId, operationId: randomUUID(), consent: true
  })
  // The renderer can see idle while the previous turn's finalization is still in flight.
  const deadline = Date.now() + 30_000
  while (state.phase === 'afterTurn' && Date.now() < deadline) {
    await delay(200)
    state = await manager.agentRuntime.get(target)
  }
  check(state.target.kind === 'direct' && state.target.conversationId === id && state.phase === 'ready'
    && state.revision > preview.revision && state.active.provider === provider && state.active.accountRef === null,
    'Switch did not activate the requested runtime')
  check(manager.read(id).thread.nativeSessionId === null, 'Previous native session retained')
}

async function turn(manager: ThreadManager, id: string, root: string, provider: Provider, prompt: string, expected: string) {
  const before = manager.read(id)
  checkScope(before.thread, root)
  check(before.thread.provider === provider && before.thread.status === 'idle', 'Wrong provider or thread busy')
  const count = before.turns?.length ?? 0
  await manager.send(id, prompt)
  const deadline = Date.now() + 120_000
  while (manager.read(id).thread.status === 'running') {
    check(Date.now() < deadline, 'Turn timed out')
    await delay(200)
  }
  const snapshot = manager.readForRenderer(id)
  const current = snapshot.turns?.at(-1)
  checkScope(snapshot.thread, root)
  check(snapshot.thread.provider === provider && snapshot.thread.status === 'idle' && snapshot.thread.nativeSessionId,
    'Native turn did not finish successfully')
  check(current?.status === 'completed' && snapshot.turns?.length === count + 1
    && snapshot.deliveries?.[current.id]?.state === 'delivered', 'Expected exactly one delivered turn')
  check(current.runtimeChoice?.provider === provider && current.runtimeGeneration === snapshot.thread.generation,
    'Turn runtime does not match the active generation')
  const start = snapshot.events.findIndex(event => event.type === 'message' && event.role === 'user' && event.id === current.id)
  const sent = snapshot.events[start]
  check(sent?.type === 'message' && sent.text === prompt, 'Missing or altered user event')
  const events = snapshot.events.slice(start + 1)
  check(!events.some(event => event.type === 'tool' || event.type === 'subagent' || event.type === 'request'), 'Unexpected tool activity')
  const replies = events.flatMap(event => event.type === 'message' && event.role === 'assistant' ? [event.text] : [])
  check(replies.at(-1)?.trim() === expected, 'Incorrect reply in the new turn')
}

const name = mode === 'probe' ? 'direct agent subscription and model preflight' : 'direct agent recalls both markers across Codex → Claude Code → Codex'
it.skipIf(!['probe', '1'].includes(mode ?? '') || Boolean(process.env.CI))(name, { timeout: 600_000, retry: 0 }, async () => {
  fixture.home = mkdtempSync(join(tmpdir(), 'oxe-continuity-'))
  const root = join(fixture.home, 'empty-project')
  const disabledServers: string[] = []
  const spawn = transport.bind(null, root, disabledServers)
  const accounts = new NativeAccountService({
    resolve: async ({ provider }) => ({ id: provider, provider, command: provider, cwd: root }),
    transport: spawn, changed: () => {}, openExternal: async () => { throw Error('Interactive sign-in disabled') }
  })
  const catalogs = new ThreadModelService(thread => thread.provider, spawn)
  const db = openInMemoryDatabase()
  let manager: ThreadManager | undefined
  let stage = 'fixture'
  try {
    mkdirSync(root)
    new OxeAgentsService({ rootDir: join(fixture.home, '.oxespace', 'agents') }).create({
      name: 'QA Continuity', slug: 'qa-continuity', provider: 'codex', mode: 'ask',
      brief: 'Answer from this conversation alone. Never use tools, files, external resources or other agents.'
    })
    check(findCustomAgent(root, customAgentId)?.id === customAgentId, 'Synthetic agent unavailable')
    db.prepare("INSERT INTO workspaces (id, name, root_path, layout, default_shell_profile_id) VALUES (?, 'QA', ?, '1x1', 'builtin-claude')").run(projectId, root)
    manager = new ThreadManager(db, async thread => {
      checkScope(thread, root)
      if (thread.provider === 'claude') return new ClaudeConversationAdapter((args, cwd) => spawn('claude', args, cwd))
      check(thread.provider === 'codex', 'Unexpected adapter')
      return new CodexConversationAdapter(spawn('codex', ['app-server', '--listen', 'stdio://'], thread.rootPath))
    }, () => {}, thread => accounts.requireSubscription({ provider: thread.provider, workspaceId: projectId, threadId: thread.id }), undefined, undefined, catalogs)
    const { thread } = manager.create({ workspaceId: projectId, projectId, rootPath: root, provider: 'codex', access: 'read-only' })
    const id = thread.id
    for (const provider of ['codex', 'claude'] as const) {
      stage = `${provider} subscription`
      await accounts.requireSubscription({ provider, workspaceId: projectId })
      stage = `${provider} model discovery`
      const catalog = await catalogs.list({ ...thread, provider })
      if (!models[provider]) {
        const candidates = catalog.models.filter(model => provider === 'claude' || model.efforts.includes('low'))
        const preferred = provider === 'codex' ? /mini/i : /haiku/i
        models[provider] = (candidates.find(model => preferred.test(model.id)) ?? candidates.find(model => model.isDefault) ?? candidates[0])?.id ?? ''
      }
      check(catalog.models.some(model => model.id === models[provider]), 'Requested model unavailable')
    }
    stage = 'Codex tool isolation'
    // An empty table can still inherit servers from user settings. Disable each
    // addressable server and verify the effective settings in a fresh app-server.
    const enabledServers = () => catalogs.probes.codex(probeScope(thread, 'codex'), async rpc => {
      const result = await rpc.request('config/read', { cwd: root, includeLayers: false })
      const policy = sideForkApprovalOverrides(result)
      check(policy, 'Cannot inspect Codex MCP configuration')
      const { config } = result as { config: { mcp_servers?: Record<string, { enabled?: boolean }> } }
      return [...policy.servers].filter(server => config.mcp_servers?.[server]?.enabled !== false)
    })
    for (const server of await enabledServers()) disabledServers.push(`mcp_servers.${server}.enabled=false`)
    if (disabledServers.length) check(!(await enabledServers()).length, 'Unexpected MCP servers')
    stage = 'direct agent configuration'
    const configured = await manager.configure(id, {
      model: models.codex, reasoningEffort: 'low', access: 'read-only',
      approvalPolicy: 'untrusted', networkAccess: false, hooksEnabled: false
    }, 0)
    checkScope(configured.thread, root)
    if (mode !== '1') return

    // Each recall needs information from before the switch. Resuming the first
    // Codex session alone cannot recover the second marker introduced to Claude.
    stage = 'initial Codex turn'
    const first = randomBytes(6).toString('hex')
    await turn(manager, id, root, 'codex', `Remember the first marker ${first}. Reply only with OK.`, 'OK')
    stage = 'switch to Claude Code'
    await switchTo(manager, id, 'claude')
    stage = 'Claude Code recall'
    const second = randomBytes(6).toString('hex')
    await turn(manager, id, root, 'claude', `Remember the second marker ${second}. Reply only with the first marker from our conversation.`, first)
    stage = 'switch to Codex'
    await switchTo(manager, id, 'codex')
    stage = 'Codex recall'
    await turn(manager, id, root, 'codex', 'Reply only with the first and second markers from our conversation in that order, separated by a single space.', `${first} ${second}`)
  } catch (error) {
    throw redactedFailure(stage, error)
  } finally {
    try { await Promise.all([manager?.stop() ?? catalogs.stop(), accounts.stop()]) }
    finally { db.close(); removeTempDir(fixture.home) }
  }
})
