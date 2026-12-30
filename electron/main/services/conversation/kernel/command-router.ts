/**
 * Thread slash-command routing: aliases, validation, integrated panels and the
 * provider operations behind /resume, /fork, /checkpoint and friends.
 *
 * Moved out of ThreadOrchestrator unchanged. It reaches the orchestrator only
 * through `CommandHost`, which names exactly what a command may touch.
 */
import { resolve } from 'node:path'
import { threadConfirmation } from '../../../../../shared/threadConfirmations'
import type { AppDatabase } from '../../../db'
import type { AgentConversationAdapter, ConversationCapabilities, ConversationThread, ThreadCommandResult, ThreadConfiguration, ThreadSnapshot } from '../../../../../shared/types/thread'
import { hasDesktopCommand } from '../../../../../shared/threadDesktopCommands'
import { THREAD_MESSAGE_MAX_CHARS } from '../../../../../shared/threadLimits'
import { PARTIAL_NATIVE_HISTORY_NOTICE } from '../../../../../shared/threadHistoryNotice'
import type { ThreadCheckpointService } from '../thread-checkpoints'
import type { ThreadNativeCli } from '../thread-cli'
import type { ThreadExportService } from '../thread-export.service'
import type { ThreadHistory, ThreadHistoryWriteOptions } from '../thread-history'
import { readClaudeArtifacts } from '../claude-artifacts-setting'
import { threadCapabilityManifest } from '../thread-capabilities'
import { runCrashRecoveryCommand } from '../thread-crash-recovery'
import { instructionLabel, instructionSources } from '../instruction-sources'
import { buildForkContextBrief } from '../fork-context'

export interface CommandHost {
  readonly db: AppDatabase
  readonly history: ThreadHistory
  readonly exports: ThreadExportService
  readonly checkpoints: ThreadCheckpointService
  readonly nativeCli?: Pick<ThreadNativeCli, 'read'> & Partial<Pick<ThreadNativeCli, 'resolveProvider'>>
  read(id: string): ThreadSnapshot
  save(snapshot: ThreadSnapshot, options?: ThreadHistoryWriteOptions): void
  create(context: Pick<ConversationThread, 'workspaceId' | 'projectId' | 'rootPath' | 'provider' | 'agentProfileId'>): ThreadSnapshot
  configure(id: string, input: ThreadConfiguration, revision: number): Promise<unknown>
  interrupt(id: string): Promise<void>
  send(id: string, text: string): Promise<void>
  sendContinuation?(id: string, text: string, tools: ReadonlySet<string>): Promise<void>
  connectAdapter(id: string, thread: ConversationThread): Promise<AgentConversationAdapter>
  assertNativeSessionAvailable(id: string, provider: ConversationThread['provider'], nativeSessionId: string | null): void
  adapterCapabilities(id: string): ConversationCapabilities | undefined
  isBusy(id: string): boolean
  isConfiguring(id: string): boolean
  /** Holds the configuring lock for a provider operation. */
  withConfiguring<T>(id: string, run: () => Promise<T>): Promise<T>
  disposeAdapter(id: string): Promise<void>
  /** Removes the conversation, its cached snapshot and its attachments. */
  deleteThread(id: string): Promise<void>
  /** OXE-170: the parallel chats of the session this main chat leads, in order; none for a parallel chat. */
  sessionChats?(id: string): string[]
}

/** OXE-170 RN-3: a parallel chat ends with its session; one still working is stopped first. */
async function endSessionChat(host: CommandHost, chatId: string, remove: boolean): Promise<void> {
  if (host.isBusy(chatId)) {
    await host.interrupt(chatId).catch(() => undefined)
    for (let attempt = 0; attempt < 50 && host.isBusy(chatId); attempt++) await new Promise(resolve => setTimeout(resolve, 100))
  }
  await host.disposeAdapter(chatId)
  if (remove) { await host.deleteThread(chatId); return }
  const latest = host.read(chatId)
  if (!latest.thread.archived) { latest.thread.archived = true; host.save(latest, { eventsFrom: latest.events.length }) }
}

export async function runThreadCommand(host: CommandHost, id: string, text: string): Promise<ThreadCommandResult> {
    const crash = await runCrashRecoveryCommand(host, id, text)
    if (crash) return crash
    const match = text.trim().match(/^\/([a-z0-9][a-z0-9_:-]*)(?:\s+([\s\S]*))?$/i)
    if (!match || text.length > THREAD_MESSAGE_MAX_CHARS) throw Error('Invalid command')
    let name = match[1].toLowerCase()
    const argument = match[2]?.trim() ?? '', snapshot = host.read(id), thread = snapshot.thread
    const aliases: Record<string, string> = {
      delegation: 'delegations', approvals: 'permissions', 'allowed-tools': 'permissions', name: 'rename',
      clear: 'new', reset: 'new', cwd: 'pwd', plugin: 'plugins', config: 'settings', login: 'accounts', exit: 'quit',
      cost: 'spending', stats: 'spending', todos: 'tasks', agent: 'agents', subagents: 'agents',
      memory: 'memories', keymap: 'keybindings'
    }
    name = aliases[name] ?? name
    if (!hasDesktopCommand(thread.provider, name)) throw Error(`/${name} is not available in Chat yet. Use /help to see supported commands.`)
    if (argument && ['help', 'skills', 'accounts', 'settings', 'pwd', 'status', 'capabilities', 'instructions', 'rules', 'spending', 'work', 'events', 'copy', 'export', 'stop', 'new', 'quit', 'diff', 'usage', 'fork', 'experimental', 'debug-config', 'ps', 'tasks', 'agents', 'worktree', 'memories', 'doctor', 'add-dir', 'approve', 'import', 'theme', 'keybindings', 'terminal-setup', 'privacy-settings', 'recap'].includes(name)) throw Error(`/${name} does not accept arguments in Thread.`)
    if (name === 'delegations' && argument && !/^[a-z0-9-]{8,128}$/i.test(argument)) throw Error('Use /delegation <taskId> with an exact delegation ID.')
    if (name === 'resume' && argument) {
      const local = host.db.prepare('SELECT id FROM conversation_threads WHERE id = ?').get(argument) as { id: string } | undefined
      if (local) {
        const target = host.read(local.id)
        if (target.thread.provider !== thread.provider || target.thread.rootPath !== thread.rootPath) throw Error('Choose a conversation from this provider and project')
        if (target.thread.archived) { target.thread.archived = false; host.save(target, { eventsFrom: target.events.length }) }
        return { kind: 'navigate', threadId: target.thread.id }
      }
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(argument)) throw Error('Use a saved OXESpace conversation ID or an exact native session UUID.')
      const sameRoot = (a: string, b: string): boolean => {
        const norm = (p: string) => resolve(p.replace(/^\\\\\?\\/, '')).replace(/[\\/]+$/, '')
        return process.platform === 'win32' ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b)
      }
      const nativeId = argument.toLowerCase()
      const linked = () => {
        const rows = host.db.prepare("SELECT data_json FROM conversation_threads WHERE lower(json_extract(data_json, '$.nativeSessionId')) = ?")
          .all(nativeId) as { data_json: string }[]
        const matches = rows.map(row => JSON.parse(row.data_json) as ConversationThread)
          .filter(item => sameRoot(item.rootPath, thread.rootPath))
        if (rows.length && !matches.length) throw Error('Native session is linked to a different project')
        if (matches.length > 1) throw Error('Multiple conversations use this session. Choose a saved conversation or use its OXESpace ID.')
        return matches[0]
      }
      const existing = linked()
      if (existing) {
        const empty = (value: ThreadSnapshot) => !value.events.length && !value.page?.hasMore &&
          !value.thread.nativeHistoryCursor && value.thread.status === 'idle' && !host.isBusy(existing.id) && !host.isConfiguring(existing.id)
        let restored = host.read(existing.id)
        if (host.nativeCli && empty(restored)) {
          host.assertNativeSessionAvailable(existing.id, existing.provider, existing.nativeSessionId!)
          const history = await host.nativeCli.read(restored.thread, existing.nativeSessionId!)
          restored = host.read(existing.id)
          if (restored.thread.nativeSessionId !== existing.nativeSessionId || restored.thread.provider !== existing.provider ||
              !sameRoot(restored.thread.rootPath, thread.rootPath)) throw Error('Native session changed during resume')
          if (empty(restored) && history.events.length) {
            host.assertNativeSessionAvailable(existing.id, existing.provider, existing.nativeSessionId!)
            restored.events = history.events
            restored.thread.nativeHistoryCursor = history.cursor
            restored.thread.cliNotice = history.truncated ? PARTIAL_NATIVE_HISTORY_NOTICE : undefined
            host.save(restored, { eventsFrom: 0 })
          }
        }
        if (restored.thread.archived) { restored.thread.archived = false; host.save(restored, { eventsFrom: restored.events.length }) }
        return { kind: 'navigate', threadId: existing.id }
      }
      if (!host.nativeCli) throw Error('Native session import is unavailable')
      const provider = await host.nativeCli.resolveProvider?.(thread, nativeId) ?? thread.provider
      const agentProfileId = provider === thread.provider ? thread.agentProfileId : undefined
      host.assertNativeSessionAvailable(id, provider, nativeId)
      const history = await host.nativeCli.read({ ...thread, provider, agentProfileId }, nativeId)
      const winner = linked()
      if (winner) {
        if (winner.provider !== provider || winner.archived) throw Error('Native session changed during import. Choose a saved conversation.')
        return { kind: 'navigate', threadId: winner.id }
      }
      host.assertNativeSessionAvailable(id, provider, nativeId)
      const imported = host.create({ workspaceId: thread.workspaceId, projectId: thread.projectId, rootPath: thread.rootPath, provider, agentProfileId })
      imported.thread.nativeSessionId = nativeId
      imported.thread.title = history.title || `Recovered ${provider} session`
      if (provider === thread.provider && thread.access) imported.thread.access = thread.access
      imported.events = history.events
      imported.thread.nativeHistoryCursor = history.cursor
      imported.thread.cliNotice = history.truncated ? PARTIAL_NATIVE_HISTORY_NOTICE : undefined
      host.save(imported, { eventsFrom: 0 })
      return { kind: 'navigate', threadId: imported.thread.id }
    }
    const surfaces: Record<string, NonNullable<ThreadCommandResult['surface']>> = {
      help: 'commands', skills: 'commands', accounts: 'accounts', logout: 'accounts', settings: 'settings',
      resume: 'sessions', import: 'sessions', delegations: 'delegations', usage: 'usage',
      agents: 'work', approve: 'rules', tasks: 'background'
    }
    if (surfaces[name]) return { kind: 'panel', surface: surfaces[name], title: name, ...(name === 'delegations' && argument ? { text: argument } : {}) }
    const settingsPages: Record<string, NonNullable<ThreadCommandResult['settingsPage']>> = {
      theme: 'appearance', keybindings: 'keyboard', 'terminal-setup': 'terminal', 'privacy-settings': 'privacy'
    }
    if (settingsPages[name]) return { kind: 'panel', surface: 'settings', settingsPage: settingsPages[name], title: name }
    if (name === 'mcp' && thread.provider !== 'codex') return { kind: 'panel', surface: 'settings', settingsPage: 'mcp', title: 'MCP & Skills' }
    if (name === 'plugins' && thread.provider !== 'codex') return { kind: 'panel', surface: 'settings', settingsPage: 'mcp', title: 'Plugins & Skills' }
    if (name === 'ps' && thread.provider !== 'codex') return { kind: 'panel', surface: 'background', title: 'Background activity' }
    if (name === 'memories' && thread.provider !== 'codex') name = 'instructions'
    if (name === 'worktree') {
      const owned = thread.ownedWorktree
      return { kind: 'panel', title: 'Worktree', rows: [
        { label: 'Directory', detail: thread.rootPath },
        { label: 'Workspace ID', detail: thread.workspaceId },
        { label: 'Isolated worktree', detail: owned ? `Yes (${owned.branch})` : 'No (shared project directory)' },
        ...(owned ? [{ label: 'Worktree path', detail: owned.path }] : [])
      ] }
    }
    if (name === 'add-dir') {
      return { kind: 'panel', title: 'Working directory', text: 'Each conversation runs scoped to its project root or isolated worktree. Create a new conversation in another workspace or worktree to work in a different directory.', rows: [
        { label: 'Current directory', detail: thread.rootPath },
        { label: 'Workspace ID', detail: thread.workspaceId }
      ] }
    }
    if (name === 'mention') {
      return { kind: 'panel', title: 'Mention a file', text: 'Type @ in the message composer to search and attach a workspace file.' }
    }
    if (name === 'side' || name === 'btw') {
      return { kind: 'panel', title: 'Side conversation', text: 'Use /btw <question> or /side <question> in the message composer to open the read-only Side Chat drawer.' }
    }
    if (name === 'doctor') {
      const sources = instructionSources(thread.provider, thread.rootPath)
      const live = host.adapterCapabilities(id)
      const manifest = live || !thread.capabilities ? threadCapabilityManifest(thread.provider, live, !!live, undefined, thread) : thread.capabilities
      const enabledCount = Object.values(manifest.features).filter(f => f.implemented && f.enabled).length
      const totalCount = Object.keys(manifest.features).length
      return { kind: 'panel', title: 'Session diagnostics', rows: [
        { label: 'Provider', detail: thread.provider },
        { label: 'Status', detail: thread.status },
        { label: 'Connection', detail: thread.connection?.state ?? 'closed' },
        { label: 'Model / Effort', detail: `${thread.model || 'Provider default'} · ${thread.reasoningEffort || 'Automatic'}` },
        { label: 'Access / Approvals', detail: `${thread.access ?? 'read-only'} · ${thread.approvalPolicy ?? 'on-request'}` },
        { label: 'Native hooks', detail: thread.hooksEnabled ? 'enabled' : 'disabled' },
        { label: 'Instruction files', detail: `${sources.length} found` },
        ...(thread.provider === 'claude' ? [
          { label: 'Claude artifacts · Settings', detail: readClaudeArtifacts(host.db) ? 'On' : 'Off' },
          { label: 'Claude artifacts · Session', detail: !live ? 'No live session. Start a turn to check the available tools.' : manifest.features.artifacts?.reason ?? 'Not verified yet' }
        ] : []),
        { label: 'Capabilities', detail: `${enabledCount}/${totalCount} active` },
        { label: 'Directory', detail: thread.rootPath },
        { label: 'Native session ID', detail: thread.nativeSessionId ?? 'Not started' }
      ] }
    }
    if (name === 'hooks' && (thread.provider !== 'codex' || argument)) {
      if (argument && !['on', 'off'].includes(argument.toLowerCase())) throw Error('Use /hooks, /hooks on, or /hooks off')
      if (!argument) return { kind: 'panel', title: 'Lifecycle hooks', text: thread.hooksEnabled ? 'Native hooks are enabled for this conversation. Use /hooks off to disable them.' : 'Native hooks are disabled for this conversation. Use /hooks on to enable them.', rows: [{ label: 'Native hooks', detail: thread.hooksEnabled ? 'enabled' : 'disabled' }] }
      await host.configure(id, { hooksEnabled: argument.toLowerCase() === 'on' }, thread.configurationRevision ?? 0)
      return { kind: 'applied' }
    }
    if (name === 'fast' && thread.provider !== 'codex') {
      throw Error('Fast service is unavailable in this Chat. Use the provider CLI for speed options or /effort for reasoning.')
    }
    if (['model', 'effort', 'permissions'].includes(name)) {
      if (!argument) return { kind: 'panel', surface: name as 'model' | 'effort' | 'permissions' }
      const [model, effort, extra] = argument.split(/\s+/)
      if (extra || name !== 'model' && effort) throw Error('Too many command arguments')
      if (name === 'permissions' && !['read-only', 'workspace-write', 'full-access'].includes(model)) throw Error('Choose read-only, workspace-write or full-access')
      await host.configure(id, name === 'model' ? { model, ...(effort ? { reasoningEffort: effort } : {}) } : name === 'effort' ? { reasoningEffort: model } : { access: model as ThreadConfiguration['access'] }, thread.configurationRevision ?? 0)
      return { kind: 'applied' }
    }
    if (name === 'plan') {
      if (argument && !['on', 'off'].includes(argument)) throw Error('Use /plan on or /plan off')
      await host.configure(id, { mode: argument === 'off' ? 'default' : 'plan' }, thread.configurationRevision ?? 0); return { kind: 'applied' }
    }
    if (name === 'pwd') return { kind: 'panel', title: 'Project directory', text: thread.rootPath }
    if (name === 'status') {
      const operation = host.history.operations(id).at(-1)
      return { kind: 'panel', title: 'Conversation status', rows: [
      { label: 'Conversation ID', detail: thread.id }, { label: 'Project ID', detail: thread.projectId }, { label: 'Workspace ID', detail: thread.workspaceId },
      { label: 'Provider', detail: thread.provider }, { label: 'Status', detail: thread.status }, { label: 'Model', detail: thread.model || 'Provider default' }, { label: 'Effort', detail: thread.reasoningEffort || 'Automatic' },
      { label: 'Access', detail: thread.access ?? 'read-only' }, { label: 'Network', detail: thread.networkAccess ? 'allowed' : 'blocked' }, { label: 'Approvals', detail: thread.approvalPolicy ?? 'on-request' }, { label: 'Mode', detail: thread.mode ?? 'default' }, { label: 'Hooks', detail: thread.hooksEnabled ? 'native hooks enabled' : 'disabled' },
      { label: 'Connection', detail: thread.connection?.state ?? 'closed' }, { label: 'Generation', detail: String(thread.generation ?? 1) },
      { label: 'Operation', detail: operation ? `${operation.id} · ${operation.state}` : 'None' },
      { label: 'Directory', detail: thread.rootPath }, { label: 'Native session ID (resume)', detail: thread.nativeSessionId ?? 'Not started' }
    ] }
    }
    if (name === 'instructions') {
      // The provider loads these itself; this only shows what it will read and from where.
      const sources = instructionSources(thread.provider, thread.rootPath)
      const scopeLabel = { user: 'user', project: 'project', directory: 'subdirectory', local: 'local (not committed)', rules: 'rule' } as const
      return { kind: 'panel', title: 'Instruction files', text: sources.length
        ? `${thread.provider === 'claude' ? 'Claude Code' : thread.provider === 'antigravity' ? 'Antigravity' : 'Codex'} reads these files when the session starts, in this order. Edit them in the project to change how the agent behaves.`
        : `No ${thread.provider === 'claude' ? 'CLAUDE.md' : thread.provider === 'antigravity' ? 'GEMINI.md or AGENTS.md' : 'AGENTS.md'} instruction files were found for this project.`,
      rows: sources.map(source => ({ label: instructionLabel(source, thread.rootPath), detail: `${scopeLabel[source.scope]} · ${source.bytes.toLocaleString()} bytes${source.paths ? ` · only for ${source.paths.join(', ')}` : ''}` })) }
    }
    if (name === 'capabilities') {
      const manifest = thread.capabilities ?? threadCapabilityManifest(thread.provider, host.adapterCapabilities(id))
      return { kind: 'panel', title: 'Chat capabilities', rows: Object.entries(manifest.features).map(([label, value]) => ({ label, detail: value.implemented ? [value.verified, value.enabled ? 'enabled' : 'disabled', value.reason].filter(Boolean).join(' · ') : value.reason ?? 'Unavailable' })) }
    }
    if (name === 'copy' || name === 'export') return { kind: 'panel', title: name === 'copy' ? 'Copy response' : 'Export conversation', text: name === 'copy'
      ? snapshot.events.filter(event => event.type === 'message' && event.role === 'assistant').map(event => event.type === 'message' ? event.text : '').at(-1) ?? ''
      : host.exports.markdown(host.history.readImported(id)) }
    if (name === 'stop') { if (host.isBusy(id)) await host.interrupt(id); return { kind: 'applied' } }
    if ((name === 'archive' || name === 'delete') && argument === 'confirm' && host.isBusy(id)) {
      await host.interrupt(id)
      for (let attempt = 0; attempt < 50 && host.isBusy(id); attempt++) await new Promise(resolve => setTimeout(resolve, 100))
      if (host.isBusy(id)) throw Error('The active turn has not stopped. Try again after it finishes.')
    }
    // A name is OXESpace's label (and Codex's thread name): it does not touch the turn, so a long or
    // background-waiting turn must not block it.
    if (name === 'rename') {
      if (!argument) return { kind: 'panel', surface: 'rename', title: 'Rename conversation' }
      if (thread.provider === 'codex' && thread.nativeSessionId && !host.isBusy(id)) await (await host.connectAdapter(id, thread)).command?.('rename', argument.slice(0, 120))
      const latest = host.read(id); latest.thread.title = argument.slice(0, 120); host.save(latest, { eventsFrom: latest.events.length }); return { kind: 'applied' }
    }
    if (host.isBusy(id) || host.isConfiguring(id)) throw Error('Finish the active operation before running this command')
    if (name === 'new') {
      const created = host.create({ workspaceId: thread.workspaceId, projectId: thread.projectId, rootPath: thread.rootPath, provider: thread.provider })
      Object.assign(created.thread, { model: thread.model, reasoningEffort: thread.reasoningEffort, access: thread.access, networkAccess: thread.networkAccess, approvalPolicy: thread.approvalPolicy, mode: thread.mode, hooksEnabled: thread.hooksEnabled })
      host.save(created, { eventsFrom: created.events.length }); return { kind: 'navigate', threadId: created.thread.id }
    }
    if (name === 'archive' || name === 'delete') {
      if (argument !== 'confirm') return { kind: 'confirm', confirm: threadConfirmation(name) }
      for (const chatId of host.sessionChats?.(id) ?? []) await endSessionChat(host, chatId, name === 'delete')
      await host.disposeAdapter(id)
      if (name === 'delete') await host.deleteThread(id)
      else { const latest = host.read(id); latest.thread.archived = true; host.save(latest, { eventsFrom: latest.events.length }) }
      return { kind: 'navigate' }
    }
    if (name === 'quit') { await host.disposeAdapter(id); return { kind: 'applied' } }
    // The changes panel shows branch and uncommitted diffs with line comments for the agent.
    if (name === 'diff') return { kind: 'panel', surface: 'changes', title: 'Project changes' }
    if (name === 'rules') return { kind: 'panel', surface: 'rules', title: 'Permission rules' }
    if (name === 'work') return { kind: 'panel', surface: 'work', title: 'Agent Work' }
    if (name === 'spending') return { kind: 'panel', surface: 'spending', title: 'Spending' }
    if (name === 'events') return { kind: 'panel', surface: 'events', title: 'Conversation events' }
    if (name === 'checkpoint') {
      const [action = 'list', checkpointId, extra] = argument.split(/\s+/).filter(Boolean)
      if (extra || !['list', 'restore', 'delete'].includes(action) || action !== 'list' && !checkpointId) throw Error('Use /checkpoint, /checkpoint restore <id>, or /checkpoint delete <id>')
      if (action === 'restore') {
        const restored = await host.checkpoints.restore(id, checkpointId)
        return { kind: 'panel', title: 'Checkpoint restored', text: `${restored.fileCount} file${restored.fileCount === 1 ? '' : 's'} restored. Conversation history was not rewound.` }
      }
      if (action === 'delete') { host.checkpoints.delete(id, checkpointId); return { kind: 'applied', title: 'Checkpoint deleted' } }
      const rows = host.checkpoints.list(id).map(value => ({ id: value.state === 'ready' || value.state === 'conflict' ? `/checkpoint restore ${value.id}` : undefined, label: value.label, ...(value.turnId ? { turnId: value.turnId } : {}), detail: `${value.state} · ${value.fileCount} file${value.fileCount === 1 ? '' : 's'} · ${new Date(value.createdAt).toLocaleString()}${value.error ? ` · ${value.error}` : ''}` }))
      return { kind: 'panel', title: 'File checkpoints', text: 'Restore changes files only. Conversation history, Git index and unrelated dirty files are preserved.', rows }
    }
    if (['review', 'compact'].includes(name)) { await host.send(id, text); return { kind: 'applied' } }
    if (name === 'recap') {
      await host.send(id, 'Provide a concise recap of this conversation so far: what was completed, key decisions made, and any open next steps.')
      return { kind: 'applied' }
    }
    if (name === 'init') {
      const targetFile = thread.provider === 'claude' ? 'CLAUDE.md' : thread.provider === 'antigravity' ? 'GEMINI.md' : 'AGENTS.md'
      await host.send(id, `Inspect this repository and create or update ${targetFile} with concise project architecture, build/test commands, and conventions.${argument ? ` Focus on: ${argument}` : ''}`)
      return { kind: 'applied' }
    }
    if (name === 'output-style' || name === 'personality') {
      if (!argument) return { kind: 'panel', title: name === 'output-style' ? 'Output style' : 'Response style', text: `Use /${name} <style> to instruct the agent how to format and tailor its responses in this conversation.` }
      await host.send(id, `For the rest of this conversation, adopt the following response style: ${argument}`)
      return { kind: 'applied' }
    }
    // Rewind left 1.5.0: the command is not offered, and typing it says so instead of reaching the provider.
    if (name === 'rewind') throw Error('Rewind is not available in OXESpace. To undo what a turn changed, use Undo on its changes.')
    // Claude forks natively on its first turn via `--resume <parentId> --fork-session --session-id <newId>`.
    // Antigravity (and session-less Claude threads) fork via a redacted writable continuation brief.
    if (name === 'fork' && thread.provider !== 'codex') {
      const fork = host.create({ workspaceId: thread.workspaceId, projectId: thread.projectId, rootPath: thread.rootPath, provider: thread.provider, agentProfileId: thread.agentProfileId })
      const events = host.history.readImported(id).events
      const isClaudeNativeFork = thread.provider === 'claude' && Boolean(thread.nativeSessionId)
      const pendingForkContext = isClaudeNativeFork ? undefined : buildForkContextBrief(thread, events)
      fork.thread = {
        ...fork.thread,
        nativeSessionId: null,
        ...(isClaudeNativeFork ? { forkFromNativeSessionId: thread.nativeSessionId! } : {}),
        ...(pendingForkContext ? { pendingForkContext } : {}),
        model: thread.model,
        reasoningEffort: thread.reasoningEffort,
        access: thread.access,
        networkAccess: thread.networkAccess,
        approvalPolicy: thread.approvalPolicy,
        mode: thread.mode,
        hooksEnabled: thread.hooksEnabled,
        customAgentId: thread.customAgentId,
        disabledMcpTools: thread.disabledMcpTools ? [...thread.disabledMcpTools] : undefined,
        title: thread.title ? `${thread.title} · fork` : ''
      }
      fork.events = events
      host.save(fork)
      return { kind: 'navigate', threadId: fork.thread.id }
    }
    // Reserve ownership while starting/querying a provider operation.
    return host.withConfiguring(id, async () => {
      const adapter = await host.connectAdapter(id, thread)
      if (!adapter.command) throw Error('This provider does not expose the requested operation')
      const parent = thread.nativeSessionId
      const result = await adapter.command(name, argument).catch(error => {
        if (name === 'fork' && error instanceof Error && error.message.includes('protocol message exceeds size limit')) {
          throw Error('Fork response too large. Check Resume for the new session before trying again.')
        }
        throw error
      })
      if (name === 'fork') {
        const child = result.threadId
        if (!child || child.toLowerCase() === parent?.toLowerCase()) throw Error('The provider did not confirm a new session.')
        // The provider already created the child. Resolve its history before making
        // a local row, so a failed read leaves one recoverable native fork.
        const history = host.nativeCli
          ? await host.nativeCli.read({ ...thread, nativeSessionId: child }, child).catch(error => {
              if (error instanceof Error && error.message.includes('protocol message exceeds size limit') &&
                /^[0-9a-f-]{36}$/i.test(child)) throw Error('Fork history exceeds the size limit. Open the existing fork with /resume ' + child)
              throw error
            })
          : undefined
        const events = history?.events ?? host.history.readImported(id).events
        if (host.read(id).thread.nativeSessionId !== parent) throw Error('Parent session changed during fork')
        if (host.db.prepare("SELECT id FROM conversation_threads WHERE lower(json_extract(data_json, '$.nativeSessionId')) = ? LIMIT 1").get(child.toLowerCase())) {
          throw Error('This session is already linked. Open the saved conversation.')
        }
        host.assertNativeSessionAvailable(id, thread.provider, child)
        const fork = host.create({ workspaceId: thread.workspaceId, projectId: thread.projectId, rootPath: thread.rootPath, provider: thread.provider })
        fork.thread = { ...fork.thread, nativeSessionId: child, model: thread.model, reasoningEffort: thread.reasoningEffort, access: thread.access, networkAccess: thread.networkAccess, approvalPolicy: thread.approvalPolicy, mode: thread.mode, hooksEnabled: thread.hooksEnabled, title: thread.title ? `${thread.title} · fork` : '' }
        fork.events = events
        fork.thread.nativeHistoryCursor = history?.cursor
        fork.thread.cliNotice = history?.truncated ? PARTIAL_NATIVE_HISTORY_NOTICE : undefined
        try { host.save(fork) } catch (error) {
          await host.deleteThread(fork.thread.id)
          throw error
        }
        return { kind: 'navigate', threadId: fork.thread.id }
      }
      return result
    })
  
}
