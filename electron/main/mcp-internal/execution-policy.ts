import type { MCP_COVERAGE, McpLevel } from '../../../shared/mcp-coverage'

// These are eligible for single-call consent, never automatically authorized.
// A new tool in an existing domain cannot inherit external access.
const externalReads = new Set([
  'oxespace_operations', 'oxespace_list_workspaces', 'oxespace_list_panes', 'oxespace_list_scripts',
  'oxespace_list_worktrees', 'oxespace_list_background_jobs', 'oxespace_get_job_output',
  'oxespace_git', 'oxespace_search', 'oxespace_tasks', 'oxespace_threads',
  'oxespace_terminal', 'oxespace_github', 'oxespace_skills', 'oxespace_settings',
  'oxespace_mcp_servers', 'oxespace_usage', 'oxespace_diagnostics', 'oxespace_integration',
  'oxespace_agents', 'oxespace_oxeagents', 'oxespace_tools_search', 'oxespace_quality_check'
])

// Unknown domains inherit no replay or retention. Checks at the resource and
// execution boundary still apply even when a domain permits retained output.
const replayAndRetain = [
  'context.discovery', 'delegation.use', 'work.plans', 'thread.read', 'thread.oxe_agents',
  'code.agent_profiles', 'git.read', 'github.read', 'code.tasks', 'skills.use', 'code.terminal_output',
  'mcp.servers', 'search.text', 'diagnostics.read', 'usage.read', 'code.workspaces',
  'code.workspace_settings', 'settings.policy', 'code.integration', 'code.panes', 'code.worktrees',
  'code.scripts', 'code.background_jobs', 'search.code'
] satisfies Array<keyof typeof MCP_COVERAGE>
const retainOnly = [
  'channels.use', 'thread.drive', 'git.change', 'github.change', 'code.notifications',
  'code.agents', 'web_preview.use', 'android.screenshot', 'android.lifecycle'
] satisfies Array<keyof typeof MCP_COVERAGE>
const replay = new Set<string>(replayAndRetain)
const retain = new Set<string>([...replayAndRetain, ...retainOnly])

export function executionPolicy(name: string, domain: string, level: McpLevel) {
  return {
    replay: level === 'read' && replay.has(domain) && name !== 'oxespace_tools_enable' && name !== 'oxespace_get_job_output',
    retain: retain.has(domain),
    external: externalReads.has(name) && level === 'read',
    job: name === 'oxespace_run_script'
  }
}

export function eligibleExternalRead(name: string, action?: unknown) {
  return externalReads.has(name) && !(name === 'oxespace_operations' && action === 'cancel')
}
