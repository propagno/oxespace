import { startJob } from '../services/job-commands'
import { relative, resolve, sep } from 'node:path'
import { inspectWorkspaceScript, realpathNative } from '../services/file-system.service'
import { ActionRefused } from '../services/agent-actions/agent-actions'
import { discoverScripts } from '../services/scripts-discovery.service'
import { runGated } from './app-settings-actions'
import { resolveScope, str, type ActionScope, type Args } from './domain-tool'
import { toolCallBlocked } from './tool-policy'
import type { ToolContext, ToolEntry } from './tool-registry'

function refuse(message: string): never {
  throw new ActionRefused(message, 'invalid')
}

async function snapshot(args: Args, scope: ActionScope, ctx: ToolContext) {
  if (!scope.actor.authenticated || scope.owner?.kind !== 'pane' || !scope.workspaceId) {
    throw new ActionRefused('A live Code execution is required to run a script.', 'no-execution')
  }
  const ws = ctx.workspaceServ.get(scope.workspaceId)
  if (!ws || scope.effectiveAccess !== 'full-access') throw new ActionRefused('Running workspace code requires full access.', 'access-ceiling')
  if (Object.keys(args).some(key => key !== 'scriptId' && key !== 'paneRootPath')) refuse('Unexpected script argument.')
  const id = str(args, 'scriptId')
  if (!id) refuse('A scriptId from oxespace_list_scripts is required.')
  const root = await realpathNative(ws.rootPath)
  const target = (await discoverScripts(ctx.fileSystem, ws.id, ws.rootPath)).find(item => item.id === id)
  if (!target) refuse('Script not found. Call oxespace_list_scripts first.')
  const npm = target.extension === 'npm'
  const { file, cwd, digest } = await inspectWorkspaceScript(root, resolve(root, str(args, 'paneRootPath') ?? '.'),
    resolve(root, npm ? 'package.json' : target.relativePath), npm)
    .catch(() => refuse('Check the script and working directory inside this workspace. For npm, use the workspace root.'))
  const interpolated = npm ? target.name : resolve(ws.rootPath, target.relativePath)
  if (/[\r\n"$`\\]/.test(interpolated.replaceAll(sep, '/')) || (process.platform === 'win32' && /[%!]/.test(interpolated))) {
    refuse('The script name cannot be represented safely in this shell.')
  }
  const job = { workspaceId: ws.id, workspaceRootPath: ws.rootPath, command: target.command, label: target.name,
    paneRootPath: resolve(ws.rootPath, relative(root, cwd)) }
  const text = JSON.stringify({ command: job.command, workspace: ws.id, root, cwd, file, sha256: digest }, null, 2)
  return { job, text, actor: scope.actor.key, location: { root, cwd } }
}

export const runApprovedScript: ToolEntry['handler'] = async (raw, ctx) => {
  // Keep the reviewed snapshot local to this invocation, including concurrent requests.
  let reviewed: Awaited<ReturnType<typeof snapshot>>
  return runGated({
    tool: 'oxespace_run_script', level: 'confirm',
    confirm: async (args, scope) => {
      reviewed = await snapshot(args, scope, ctx)
      return { risk: 'critical', summary: 'Run workspace code', text: reviewed.text }
    },
    handler: async () => {
      const current = await snapshot(raw as Args, await resolveScope(ctx), ctx)
      const live = ctx.executions?.authenticate(ctx.executionId, ctx.executionToken, ctx.workspaceId)
      const workspace = ctx.workspaceServ.get(current.job.workspaceId)
      if (!live || live.id !== reviewed.actor || current.actor !== reviewed.actor || current.text !== reviewed.text ||
          workspace?.rootPath !== current.job.workspaceRootPath ||
          (workspace.accessCeiling ?? 'full-access') !== 'full-access' ||
          (live.access ?? 'full-access') !== 'full-access' ||
          toolCallBlocked('oxespace_run_script', ctx)) {
        refuse('Script, workspace or permission changed. Request a new approval.')
      }
      const job = startJob(ctx.background, { ...current.job, confirmed: true }, reviewed.location)
      return { content: [{ type: 'text', text: JSON.stringify({ jobId: job.id, status: job.status }) }] }
    }
  }, raw, ctx)
}
