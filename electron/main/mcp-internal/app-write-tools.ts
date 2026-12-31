import type { ToolContext, ToolEntry } from './tool-registry'
import { bool, codeWorkspace, domainTool, int, parsed, service, str, type ActionScope, type Args } from './domain-tool'
import { ActionRefused } from '../services/agent-actions/agent-actions'
import { mainMessage, type MainMessage } from '../../../shared/messages'
import {
  parseGitHubCreateCheckpointInput, parseGitHubCreatePullRequestInput, parseGitHubCreateReleaseInput, parseGitHubFileInput,
  parseGitHubRestoreCheckpointInput, parseGitHubWorkflowRunInput, parseTaskCreateInput, parseTaskReorderInput, parseTaskUpdateInput
} from '../ipc/validation'
import type { ConversationThread, MessageAuthor } from '../../../shared/types/thread'
import type { Task } from '../../../shared/types/task'
import { lazy } from './app-settings-tools'
import { displayKey, execGit } from '../utils/safe-git'

/**
 * Where `git push` would send the branch, as git resolves it (push remote, `pushurl`, `pushInsteadOf`), so the person
 * approves the real destination and not a remote name the repository can repoint (SECURITY #387 H3).
 */
async function pushDestination(rootPath: string, branch: string | null | undefined): Promise<string> {
  try {
    const ref = branch ? `refs/heads/${branch}` : 'HEAD'
    const remote = (await execGit(rootPath, ['for-each-ref', '--format=%(push:remotename)', ref], { timeout: 5000 })).stdout.trim() || 'origin'
    const url = (await execGit(rootPath, ['remote', 'get-url', '--push', '--', remote], { timeout: 5000 })).stdout.trim()
    return url ? `${displayKey(remote, 60)}: ${displayKey(url, 300)}` : 'unknown'
  } catch { return 'unknown' }
}

/**
 * Tools that change the app. They are separate from the read tools so a
 * read-only Thread keeps every read and gets none of these, and so the bridge
 * never retries them on its own. Things a person must keep (approvals, access,
 * credentials, trust, typing into an agent's terminal) have no action here.
 */

const workspaceInput = (scope: ActionScope) => ({ workspaceId: scope.workspaceId ?? 'mcp', rootPath: scope.rootPath })

/** A branch, tag or ref the person can read, that git cannot mistake for an option. */
function refName(args: Args, field: string, required = true): string | undefined {
  const value = str(args, field, 200)
  if (value === undefined) { if (required) throw new ActionRefused(`${field} is required.`, 'invalid'); return undefined }
  if (!/^(?!-)[A-Za-z0-9._/@{}^~-]+$/.test(value) || value.includes('..') || value.endsWith('.lock')) throw new ActionRefused(`${field} must be a branch, tag or commit name.`, 'invalid')
  return value
}

function text(args: Args, field: string, max: number): string {
  const value = str(args, field, max)
  if (!value?.trim()) throw new ActionRefused(`${field} is required.`, 'invalid')
  return value
}

function id(args: Args, field: string): string {
  const value = str(args, field, 200)
  if (!value) throw new ActionRefused(`${field} is required.`, 'invalid')
  return value
}

function github(ctx: ToolContext) { return service(ctx, 'github') }

// ---- git ------------------------------------------------------------------

const GIT_CHANGE = domainTool('oxespace_git_change', 'Change the Git state of your project (the directory you run in). Bulk unstaging needs approval. Other local changes run directly; anything that leaves this machine or moves other terminals to another branch is approved by a person.', {
  stage: { level: 'write', description: 'Stage one file.', properties: { path: { type: 'string', maxLength: 1024, description: 'Path relative to the repository root.' } }, required: ['path'],
    run: (args, scope, ctx) => github(ctx).stageFile(parsed(() => parseGitHubFileInput({ ...workspaceInput(scope), path: args.path }))) },
  stage_all: { level: 'write', description: 'Stage every change.', run: (_a, scope, ctx) => github(ctx).stageAll(workspaceInput(scope)) },
  unstage_all: {
    level: 'confirm', description: 'Unstage the whole index without modifying worktree files.',
    confirm: (_a, scope) => ({ summary: 'unstage all changes in ' + scope.name, text: 'git reset -- :/\nin ' + scope.rootPath }),
    run: (_a, scope, ctx) => github(ctx).unstageAll(workspaceInput(scope))
  },
  unstage: { level: 'write', description: 'Unstage one file (its changes stay in the work tree).', required: ['path'],
    run: (args, scope, ctx) => github(ctx).unstageFile(parsed(() => parseGitHubFileInput({ ...workspaceInput(scope), path: args.path }))) },
  commit: { level: 'write', description: 'Commit what is staged, locally.', properties: { message: { type: 'string', minLength: 1, maxLength: 5000 } }, required: ['message'],
    run: (args, scope, ctx) => github(ctx).commit({ ...workspaceInput(scope), message: text(args, 'message', 5000) }) },
  create_branch: { level: 'write', description: 'Create a branch at HEAD without switching to it.', properties: { name: { type: 'string', maxLength: 200 } }, required: ['name'],
    run: (args, scope, ctx) => github(ctx).createBranch({ ...workspaceInput(scope), name: refName(args, 'name')!, checkout: false }) },
  // Fetch and pull leave this machine, so a person approves them; only then does git get its transports
  // (electron/main/utils/safe-git-person.ts).
  fetch: {
    level: 'confirm', description: 'Fetch from the remotes.',
    confirm: (_a, scope) => ({ summary: `fetch the remotes of ${scope.name}`, text: `git fetch --all --prune\nin ${scope.rootPath}` }),
    run: (_a, scope, ctx) => github(ctx).fetch(workspaceInput(scope), { reason: 'mcp-approved:fetch' })
  },
  pull: {
    level: 'confirm', description: 'Pull, fast-forward only.',
    confirm: (_a, scope) => ({ summary: `pull ${scope.name}, fast-forward only`, text: `git pull --ff-only\nin ${scope.rootPath}` }),
    run: (_a, scope, ctx) => github(ctx).pullFfOnly(workspaceInput(scope), { reason: 'mcp-approved:pull' })
  },
  create_checkpoint: { level: 'write', description: 'Save a named checkpoint of the work tree.', properties: { description: { type: 'string', maxLength: 2000 } }, required: ['name'],
    run: (args, scope, ctx) => github(ctx).createCheckpoint(parsed(() => parseGitHubCreateCheckpointInput({ ...workspaceInput(scope), name: text(args, 'name', 200), description: args.description }))) },
  checkout: {
    level: 'confirm', description: 'Switch the work tree to another branch. Every terminal and Thread in this folder sees the switch.', required: ['name'],
    confirm: (args, scope) => ({ summary: `switch ${scope.name} to branch ${refName(args, 'name')}`, text: `git checkout ${refName(args, 'name')}\nin ${scope.rootPath}`, notes: [mainMessage('approvals.note.git.branchShared', {})] }),
    run: (args, scope, ctx) => github(ctx).checkoutBranch({ rootPath: scope.rootPath, name: refName(args, 'name')! }, { reason: 'mcp-approved:checkout' })
  },
  push: {
    level: 'confirm', description: 'Push the current branch to its upstream.',
    confirm: async (_a, scope, ctx) => {
      const status = await ctx.git?.getStatus(scope.rootPath)
      const what = status ? `${status.branch ?? 'HEAD'} → ${status.upstream ?? 'its upstream'} (${status.ahead} commit${status.ahead === 1 ? '' : 's'} ahead)` : 'the current branch'
      return { summary: `push ${status?.branch ?? 'the current branch'}`, text: `git push\n${what}\nto ${await pushDestination(scope.rootPath, status?.branch)}\nin ${scope.rootPath}` }
    },
    run: (_a, scope, ctx) => github(ctx).push(workspaceInput(scope), { reason: 'mcp-approved:push' })
  },
  restore_checkpoint: {
    level: 'confirm', description: 'Restore the work tree to a checkpoint; current changes are replaced.', properties: { checkpointId: { type: 'string', maxLength: 200 } }, required: ['checkpointId'],
    confirm: (args, scope, ctx) => {
      const checkpoint = github(ctx).listCheckpoints(workspaceInput(scope)).find(item => item.id === id(args, 'checkpointId'))
      if (!checkpoint) throw new ActionRefused('No checkpoint with that id here.', 'not-found')
      return { summary: `restore checkpoint "${checkpoint.name}"`, text: `Restore checkpoint "${checkpoint.name}"\nin ${scope.rootPath}`, notes: [mainMessage('approvals.note.checkpoint.replaces', {})] }
    },
    run: (args, scope, ctx) => github(ctx).restoreCheckpoint(parsed(() => parseGitHubRestoreCheckpointInput({ ...workspaceInput(scope), checkpointId: args.checkpointId })))
  },
  delete_checkpoint: {
    level: 'confirm', description: 'Delete a checkpoint; it cannot be restored afterwards.', required: ['checkpointId'],
    confirm: async (args, scope, ctx) => (await import('./app-settings-actions')).deleteCheckpointApproval(args, scope, ctx), run: lazy('delete_checkpoint')
  }
})

// ---- GitHub ---------------------------------------------------------------

const GITHUB_CHANGE = domainTool('oxespace_github_change', 'Act on GitHub for your project through the GitHub CLI (gh). A person approves every call, seeing exactly what will be sent.', {
  create_pull_request: {
    level: 'confirm', description: 'Open a pull request.',
    properties: { title: { type: 'string', maxLength: 300 }, body: { type: 'string', maxLength: 5000 }, base: { type: 'string', maxLength: 200 }, head: { type: 'string', maxLength: 200 }, draft: { type: 'boolean' } },
    required: ['title'],
    confirm: (args) => ({ summary: `open a pull request "${text(args, 'title', 300)}"`, text: `${bool(args, 'draft', false) ? 'Draft pull request' : 'Pull request'} into ${refName(args, 'base', false) ?? 'the default branch'} from ${refName(args, 'head', false) ?? 'the current branch'}\nTitle: ${args.title}\n\n${str(args, 'body', 5000) ?? ''}` }),
    run: (args, scope, ctx) => github(ctx).createPullRequest(parsed(() => parseGitHubCreatePullRequestInput({ ...workspaceInput(scope), title: args.title, body: args.body, base: refName(args, 'base', false), head: refName(args, 'head', false), draft: args.draft })))
  },
  set_auto_merge: {
    level: 'confirm', description: 'Turn auto-merge on or off for a pull request.', properties: { number: { type: 'integer', minimum: 1 }, enable: { type: 'boolean' } }, required: ['number', 'enable'],
    confirm: (args) => ({ summary: `${bool(args, 'enable', true) ? 'turn on' : 'turn off'} auto-merge for #${int(args, 'number', 0, 1, Number.MAX_SAFE_INTEGER)}`, text: `Auto-merge ${bool(args, 'enable', true) ? 'ON' : 'OFF'} for pull request #${int(args, 'number', 0, 1, Number.MAX_SAFE_INTEGER)}`, notes: bool(args, 'enable', true) ? [mainMessage('approvals.note.github.autoMerge', {})] : [] }),
    run: (args, scope, ctx) => github(ctx).setPullRequestAutoMerge({ ...workspaceInput(scope), number: int(args, 'number', 0, 1, Number.MAX_SAFE_INTEGER), enable: bool(args, 'enable', true) })
  },
  create_release: {
    level: 'confirm', description: 'Create a release and its tag.',
    properties: { tagName: { type: 'string', maxLength: 200 }, title: { type: 'string', maxLength: 300 }, draft: { type: 'boolean' }, notes: { type: 'string', maxLength: 5000 }, generateNotes: { type: 'boolean' }, prerelease: { type: 'boolean' } },
    required: ['tagName'],
    confirm: (args) => ({ summary: `publish release ${refName(args, 'tagName')}`, text: `${bool(args, 'draft', false) ? 'Draft release' : bool(args, 'prerelease', false) ? 'Pre-release' : 'Release'} ${args.tagName}${args.title ? ` "${args.title}"` : ''}${bool(args, 'generateNotes', false) ? '\nNotes generated by GitHub' : ''}\n\n${str(args, 'notes', 5000) ?? ''}`, notes: bool(args, 'draft', false) ? [] : [mainMessage('approvals.note.github.releasePublic', {})] }),
    run: (args, scope, ctx) => github(ctx).createRelease(parsed(() => parseGitHubCreateReleaseInput({ ...workspaceInput(scope), tagName: refName(args, 'tagName'), title: args.title, notes: args.notes, generateNotes: args.generateNotes, prerelease: args.prerelease, draft: args.draft })))
  },
  run_workflow: {
    level: 'confirm', description: 'Start a workflow (workflow_dispatch).',
    properties: { workflowId: { type: 'string', maxLength: 200, description: 'File name or id from oxespace_github workflows.' }, ref: { type: 'string', maxLength: 200 }, fields: { type: 'object', additionalProperties: { type: 'string', maxLength: 1000 }, description: 'Workflow inputs.' } },
    required: ['workflowId'],
    confirm: (args) => ({ summary: `run workflow ${refName(args, 'workflowId')}`, text: `Run workflow ${args.workflowId} on ${refName(args, 'ref', false) ?? 'the default branch'}${args.fields ? `\nInputs: ${JSON.stringify(args.fields)}` : ''}` }),
    run: (args, scope, ctx) => github(ctx).runWorkflow(parsed(() => parseGitHubWorkflowRunInput({ ...workspaceInput(scope), workflowId: refName(args, 'workflowId'), ref: refName(args, 'ref', false), fields: args.fields })))
  },
  rerun: {
    level: 'confirm', description: 'Run a workflow run again (failed jobs only by default).', properties: { runId: { type: 'integer', minimum: 1 }, failedOnly: { type: 'boolean' } }, required: ['runId'],
    confirm: (args) => ({ summary: `re-run workflow run ${int(args, 'runId', 0, 1, Number.MAX_SAFE_INTEGER)}`, text: `Re-run ${bool(args, 'failedOnly', true) ? 'the failed jobs of' : 'all jobs of'} workflow run ${int(args, 'runId', 0, 1, Number.MAX_SAFE_INTEGER)}` }),
    run: (args, scope, ctx) => github(ctx).rerunRun({ rootPath: scope.rootPath, runId: int(args, 'runId', 0, 1, Number.MAX_SAFE_INTEGER), failedOnly: bool(args, 'failedOnly', true) })
  }
})

// ---- Threads --------------------------------------------------------------

function normalizeRoot(value: string): string {
  return value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function sameRoot(a: string | undefined, b: string | undefined): boolean {
  return Boolean(a && b && normalizeRoot(a) === normalizeRoot(b))
}

async function targetThread(args: Args, scope: ActionScope, ctx: ToolContext) {
  if (!ctx.threads) throw new ActionRefused('Threads are unavailable right now.', 'unavailable')
  const manager = await ctx.threads
  const threadId = id(args, 'threadId')
  if (scope.owner?.kind === 'thread' && scope.owner.id === threadId) throw new ActionRefused('A Thread cannot act on itself through this tool.', 'invalid')
  const all = manager.list()
  const self = scope.owner?.kind === 'thread' ? all.find(thread => thread.id === scope.owner!.id) : undefined
  const thread = all.find(item => item.id === threadId && (item.projectId?.startsWith('oxeagent:') || (self ? (item.projectId === self.projectId || sameRoot(item.rootPath, self.rootPath)) : sameRoot(item.rootPath, scope.rootPath))))
  if (!thread) throw new ActionRefused('No Thread with that id in this project or personal OxeAgents. Use oxespace_threads list.', 'not-found')
  // A Thread this caller created (handoff) or one of its Agent Work workers is the caller's own to drive.
  const owned = Boolean(self && ctx.db && (ctx.db.prepare('SELECT 1 FROM mcp_thread_handoffs WHERE origin_thread_id = ? AND destination_thread_id = ?').get(self.id, thread.id)
    ))
  return { thread, owned, self }
}

/** The author of a send or steer: always an agent here, even after a person approved it, since the agent wrote the text. */
async function callerAuthor(scope: ActionScope, ctx: ToolContext): Promise<{ author: MessageAuthor }> {
  const owner = scope.owner
  const self = owner?.kind === 'thread' && ctx.threads ? (await ctx.threads).list().find(thread => thread.id === owner.id) : undefined
  return { author: self ? { kind: 'agent', label: self.title, threadId: self.id, provider: self.provider } : { kind: 'agent', label: owner?.kind === 'pane' ? 'an agent in a terminal' : 'another agent' } }
}

const ownedNote = 'A person approves unless the Thread was created by the caller (oxespace_thread_create or Agent Work).'

const metadataNote = 'Approval unless caller-created or unchanged in the same checkout and workspace with Full Access.'

function configurationChange(args: Args) {
  const model = str(args, 'model', 200), reasoningEffort = str(args, 'reasoningEffort', 30)
  if (!model && !reasoningEffort) throw new ActionRefused('Give model or reasoningEffort.', 'invalid')
  if (model && !/^[a-z0-9][a-z0-9._:/[\]-]{0,199}$/i.test(model)) throw new ActionRefused('Invalid model.', 'invalid')
  if (reasoningEffort && !/^[a-z0-9_-]{1,30}$/i.test(reasoningEffort)) throw new ActionRefused('Invalid effort.', 'invalid')
  return { model, reasoningEffort }
}

function ownedOrAsk(verb: (thread: ConversationThread, args: Args) => { summary: string; text: string; notes?: MainMessage[] },
  unchanged?: (thread: ConversationThread, args: Args) => Record<string, unknown> | undefined) {
  return async (args: Args, scope: ActionScope, ctx: ToolContext) => {
    const { thread, owned, self } = await targetThread(args, scope, ctx)
    if (owned) return null
    const approval = verb(thread, args)
    if (unchanged && scope.executionAccess === 'full-access' && scope.effectiveAccess === 'full-access' &&
        self?.projectId && !self.projectId.startsWith('oxeagent:') && self.projectId === thread.projectId &&
        self.workspaceId === scope.workspaceId && thread.workspaceId === scope.workspaceId &&
        self.rootPath === scope.rootPath && thread.rootPath === scope.rootPath && !thread.archived) {
      return { ...approval, unchanged: unchanged(thread, args) }
    }
    return approval
  }
}

const THREADS_CHANGE = domainTool('oxespace_threads_change', 'Communicate with and drive other Chat conversations (Claude Code, Codex, and Antigravity) in your project: send, steer, interrupt, configure, rename, archive. Never their access level, approvals or permission rules: those stay with the person.', {
  send: {
    level: 'confirm', description: 'Send a message (queued if the Thread is working).', approvalNote: ownedNote,
    properties: { threadId: { type: 'string', maxLength: 200 }, text: { type: 'string', minLength: 1, maxLength: 20_000 } }, required: ['threadId', 'text'],
    confirm: ownedOrAsk((thread, args) => ({ summary: `send a message to "${thread.title}"`, text: text(args, 'text', 20_000), notes: [mainMessage('approvals.note.thread.actsOnMessage', {})] })),
    run: async (args, scope, ctx) => { const { thread } = await targetThread(args, scope, ctx); await (await ctx.threads!).send(thread.id, text(args, 'text', 20_000), [], await callerAuthor(scope, ctx)); return { sent: true } }
  },
  steer: {
    level: 'confirm', description: 'Add guidance to the running turn.', approvalNote: ownedNote, required: ['threadId', 'text'],
    confirm: ownedOrAsk((thread, args) => ({ summary: `steer "${thread.title}"`, text: text(args, 'text', 20_000) })),
    run: async (args, scope, ctx) => { const { thread } = await targetThread(args, scope, ctx); await (await ctx.threads!).steer(thread.id, text(args, 'text', 20_000), [], await callerAuthor(scope, ctx)); return { steered: true } }
  },
  interrupt: {
    level: 'confirm', description: 'Stop the running turn.', approvalNote: ownedNote, required: ['threadId'],
    confirm: ownedOrAsk(thread => ({ summary: `stop the running turn of "${thread.title}"`, text: `Stop the turn of "${thread.title}"` })),
    run: async (args, scope, ctx) => { const { thread } = await targetThread(args, scope, ctx); await (await ctx.threads!).interrupt(thread.id); return { interrupted: true } }
  },
  configure: {
    level: 'confirm', description: 'Set the model and/or reasoning effort (never access, approvals or mode).', approvalNote: metadataNote,
    properties: { model: { type: 'string', maxLength: 200 }, reasoningEffort: { type: 'string', maxLength: 30 } }, required: ['threadId'],
    confirm: ownedOrAsk((thread, args) => ({ summary: `change the model of "${thread.title}"`, text: `Model: ${str(args, 'model', 200) ?? thread.model ?? 'unchanged'}\nEffort: ${str(args, 'reasoningEffort', 30) ?? 'unchanged'}` }),
      (thread, args) => {
        const { model, reasoningEffort } = configurationChange(args)
        if (thread.pendingConfiguration || (model && model !== thread.model) || (reasoningEffort && reasoningEffort !== thread.reasoningEffort)) return
        return { model: thread.model ?? null, reasoningEffort: thread.reasoningEffort ?? null }
      }),
    run: async (args, scope, ctx) => {
      const { thread } = await targetThread(args, scope, ctx)
      const { model, reasoningEffort } = configurationChange(args)
      const manager = await ctx.threads!
      const revision = (manager.read(thread.id).thread as { configurationRevision?: number }).configurationRevision ?? 0
      const next = await manager.configure(thread.id, { ...(model ? { model } : {}), ...(reasoningEffort ? { reasoningEffort } : {}) }, revision)
      return { model: next.thread.model ?? null, reasoningEffort: next.thread.reasoningEffort ?? null }
    }
  },
  rename: {
    level: 'confirm', description: 'Rename a Thread.', approvalNote: metadataNote, properties: { title: { type: 'string', maxLength: 120 } }, required: ['threadId', 'title'],
    confirm: ownedOrAsk((thread, args) => ({ summary: `rename "${thread.title}"`, text: `New name: ${text(args, 'title', 120)}` }),
      (thread, args) => thread.title === args.title ? { renamed: true } : undefined),
    run: async (args, scope, ctx) => { const { thread } = await targetThread(args, scope, ctx); await (await ctx.threads!).command(thread.id, `/rename ${text(args, 'title', 120).replace(/[\r\n]+/g, ' ')}`); return { renamed: true } }
  },
  archive: {
    level: 'confirm', description: 'Archive a Thread (it can be restored by the person).', required: ['threadId'],
    confirm: async (args, scope, ctx) => { const { thread } = await targetThread(args, scope, ctx); return { summary: `archive "${thread.title}"`, text: `Archive the Thread "${thread.title}"`, notes: thread.status === 'running' ? [mainMessage('approvals.note.agent.turnStopped', {})] : [] } },
    run: async (args, scope, ctx) => { const { thread } = await targetThread(args, scope, ctx); await (await ctx.threads!).command(thread.id, '/archive confirm'); return { archived: true } }
  }
})

// ---- Tasks ----------------------------------------------------------------

function ownTask(args: Args, scope: ActionScope, ctx: ToolContext): Task {
  const task = service(ctx, 'tasks').list(codeWorkspace(scope)).find(item => item.id === id(args, 'taskId'))
  if (!task) throw new ActionRefused('No task with that id in this workspace.', 'not-found')
  return task
}

const taskFields = {
  title: { type: 'string', maxLength: 300 }, description: { type: 'string', maxLength: 10_000 }, context: { type: 'string', maxLength: 10_000 },
  acceptanceCriteria: { type: 'string', maxLength: 10_000 }, verifyCommand: { type: 'string', maxLength: 2000, description: 'Command that checks the task; a person approves each run of it.' },
  allowedFiles: { type: 'array', items: { type: 'string', maxLength: 1024 }, maxItems: 200 }, column: { type: 'string', enum: ['backlog', 'ready', 'running', 'review', 'done'] }
}

const TASKS_CHANGE = domainTool('oxespace_tasks_change', 'Change the task board of your Code workspace. Starting a task in an agent\'s terminal stays with the person.', {
  create: { level: 'write', description: 'Create a task.', properties: taskFields, required: ['title'],
    run: async (args, scope, ctx) => service(ctx, 'tasks').create(parsed(() => parseTaskCreateInput({ workspaceId: codeWorkspace(scope), title: args.title, description: args.description, context: args.context, acceptanceCriteria: args.acceptanceCriteria, verifyCommand: args.verifyCommand, allowedFiles: args.allowedFiles, column: args.column }))) },
  update: { level: 'write', description: 'Change fields of a task.', properties: { taskId: { type: 'string', maxLength: 200 } }, required: ['taskId'],
    run: async (args, scope, ctx) => {
      const task = ownTask(args, scope, ctx)
      const { action: _action, taskId: _taskId, ...fields } = args
      return service(ctx, 'tasks').update(task.id, parsed(() => parseTaskUpdateInput(fields)))
    } },
  reorder: { level: 'write', description: 'Order the tasks of a column.', properties: { orderedIds: { type: 'array', items: { type: 'string', maxLength: 200 }, maxItems: 500 } }, required: ['column', 'orderedIds'],
    run: async (args, scope, ctx) => service(ctx, 'tasks').reorder(parsed(() => parseTaskReorderInput({ workspaceId: codeWorkspace(scope), column: args.column, orderedIds: args.orderedIds }))) },
  add_dependency: { level: 'write', description: 'Make a task wait for another.', properties: { dependsOnTaskId: { type: 'string', maxLength: 200 } }, required: ['taskId', 'dependsOnTaskId'],
    run: async (args, scope, ctx) => { const task = ownTask(args, scope, ctx); ownTask({ taskId: args.dependsOnTaskId }, scope, ctx); return service(ctx, 'tasks').addDependency(task.id, id(args, 'dependsOnTaskId')) } },
  remove_dependency: { level: 'write', description: 'Remove a dependency.', required: ['taskId', 'dependsOnTaskId'],
    run: async (args, scope, ctx) => service(ctx, 'tasks').removeDependency(ownTask(args, scope, ctx).id, id(args, 'dependsOnTaskId')) },
  verify: { level: 'confirm', description: 'Run the task\'s verify command in the workspace.', required: ['taskId'],
    confirm: (args, scope, ctx) => { const task = ownTask(args, scope, ctx); if (!task.verifyCommand.trim()) throw new ActionRefused('This task has no verify command.', 'invalid'); return { summary: `verify task "${task.title}"`, text: `${task.verifyCommand}\nin ${scope.rootPath}` } },
    run: async (args, scope, ctx) => service(ctx, 'tasks').verify({ taskId: ownTask(args, scope, ctx).id }) },
  delete: { level: 'confirm', description: 'Delete a task.', required: ['taskId'],
    confirm: (args, scope, ctx) => { const task = ownTask(args, scope, ctx); return { summary: `delete task "${task.title}"`, text: `Delete the task "${task.title}" and its history` } },
    run: async (args, scope, ctx) => { service(ctx, 'tasks').delete(ownTask(args, scope, ctx).id); return { deleted: true } } }
})

export const APP_WRITE_TOOLS: ToolEntry[] = [GIT_CHANGE, GITHUB_CHANGE, THREADS_CHANGE, TASKS_CHANGE]
export const APP_WRITE_TOOL_NAMES = APP_WRITE_TOOLS.map(tool => tool.descriptor.name)
