import type { ConversationThread, ThreadCapability, ThreadCommandCatalog, ThreadModelCatalog, ThreadProvider } from '../../../shared/types/thread'

// Only present known manifest fields. Reasons, command descriptions and IPC errors
// may contain provider output, project paths or details of the signed-in account.
export const featureKeys = [
  'conversation', 'resume', 'nativeSessions', 'modelSelection', 'effort', 'attachments',
  'artifacts', 'approvals', 'questions', 'permissions', 'elicitation', 'queue', 'localQueue',
  'redirect', 'compact', 'usageRefresh', 'steering', 'historyPagination', 'projectChanges',
  'slashCommands', 'mcp', 'mcpManagement', 'hooks', 'appsAndPlugins', 'exportEvidence',
  'nativeSessionLock', 'workingTreeEvidence', 'voiceDraft', 'subagentObservation',
  'subagentLifecycle', 'additionalProviders', 'fork', 'branch', 'alwaysAllowBeyondSession',
  'paneConversation'
] as const

export function capabilityState(feature: ThreadCapability) {
  if (feature.implemented && (!feature.authorized || !feature.enabled)) return 'configure'
  if (feature.availability === 'unavailable' || !feature.implemented) return 'unavailable'
  if (feature.availability === 'experimental') return 'experimental'
  if (feature.verified === 'native' || feature.verified === 'pilot') return 'verified'
  return feature.verified === 'fixture' ? 'app' : 'unknown'
}

export function sourceThread(
  provider: ThreadProvider, threads: readonly ConversationThread[], selectedId: string | null,
  hidden: readonly string[]
): ConversationThread | undefined {
  let latest: ConversationThread | undefined
  for (const thread of threads) {
    if (thread.provider !== provider || thread.archived || hidden.includes(thread.projectId)
      || thread.projectId.startsWith('oxeagent:')) continue
    if (thread.id === selectedId) return thread
    if (!latest || thread.updatedAt > latest.updatedAt) latest = thread
  }
  return latest
}

export function versionNumber(value?: string) {
  return value?.match(/\b[vV]?(\d+(?:\.\d+){1,3})\b/)?.[1]
}

export function modelIds(catalog: ThreadModelCatalog) {
  return [...new Set(catalog.models.map(model => model.id).filter(id =>
    typeof id === 'string' && /^[a-z0-9][a-z0-9._:[\]-]{0,99}(?:\/[a-z0-9][a-z0-9._:-]{0,79})?$/i.test(id)
  ))]
}

export function commandEntries(provider: ThreadProvider, catalog: ThreadCommandCatalog) {
  return catalog.commands.flatMap(command => {
    if (command.source !== provider && command.source !== 'oxe') return []
    if (typeof command.name !== 'string' || !/^[a-z0-9][a-z0-9_.:-]{0,99}$/i.test(command.name)) return []
    const kind: 'unavailable' | 'app' | 'cli' | 'catalog' = command.execution === 'unavailable' ? 'unavailable'
      : command.source === 'oxe' || command.execution === 'desktop' ? 'app'
      : command.execution === 'cli' ? 'cli' : 'catalog'
    return [{ name: command.name, kind }]
  })
}
