import type {
  PtyDaemonOsProcessSample,
  PtyDaemonGitBranchResult,
  PtyDaemonFileHashEntry,
  PtyDaemonGitShowBlobResult,
  PtyDaemonGitStatusResult,
  PtyDaemonNativeSessionFile,
  PtyDaemonTranscriptSearchHit,
  PtyDaemonSearchFilesListResult,
  PtyDaemonSearchWorkspaceResult,
  PtyDaemonParsedShellResult,
  PtyDaemonShellRiskResult,
  PtyDaemonRedactSecretsResult,
  PtyDaemonSqlAnalysisResult,
  PtyDaemonResourceUsageResult,
  PtyDaemonRequest
} from './pty-daemon-protocol'

export type PtyDaemonPayload = PtyDaemonRequest extends infer T ? (T extends PtyDaemonRequest ? Omit<T, 'id'> : never) : never

/** Non-interactive RPCs share the connected client's framing and recovery policy. */
export abstract class DaemonOperations {
  abstract requestRpc<T>(payload: PtyDaemonPayload, timeoutMs?: number): Promise<T>

  async sampleOsProcesses(): Promise<PtyDaemonOsProcessSample[]> {
    return this.requestRpc<PtyDaemonOsProcessSample[]>({ type: 'sampleOsProcesses' }, 4_000)
  }

  async killProcessTree(pid: number): Promise<{ terminated: boolean }> {
    return this.requestRpc<{ terminated: boolean }>({ type: 'killProcessTree', pid }, 3_000)
  }

  async gitBranch(cwd: string, home?: string): Promise<PtyDaemonGitBranchResult> {
    return this.requestRpc<PtyDaemonGitBranchResult>({ type: 'gitBranch', cwd, ...(home ? { home } : {}) }, 3_000)
  }

  async hashFiles(root: string, paths: string[]): Promise<PtyDaemonFileHashEntry[]> {
    // oxed-git caps each request at 500 paths. Keep one batch in flight per root.
    const entries: PtyDaemonFileHashEntry[] = []
    for (let offset = 0; offset < paths.length; offset += 500) {
      const batch = paths.slice(offset, offset + 500)
      entries.push(...await this.requestRpc<PtyDaemonFileHashEntry[]>({ type: 'hashFiles', root, paths: batch }, 5_000))
    }
    return entries
  }

  async gitShowBlob(root: string, rev: string, path: string): Promise<PtyDaemonGitShowBlobResult> {
    return this.requestRpc<PtyDaemonGitShowBlobResult>({ type: 'gitShowBlob', root, rev, path }, 5_000)
  }

  async gitStatus(root: string): Promise<PtyDaemonGitStatusResult> {
    return this.requestRpc<PtyDaemonGitStatusResult>({ type: 'gitStatus', root }, 5_000)
  }

  async discoverNativeSessions(input: { claudeRoot?: string; codexRoot?: string } = {}): Promise<PtyDaemonNativeSessionFile[]> {
    return this.requestRpc<PtyDaemonNativeSessionFile[]>({
      type: 'discoverNativeSessions',
      ...(input.claudeRoot ? { claudeRoot: input.claudeRoot } : {}),
      ...(input.codexRoot ? { codexRoot: input.codexRoot } : {})
    }, 5_000)
  }

  async searchTranscripts(input: { query: string; claudeRoot?: string; codexRoot?: string; limit?: number }): Promise<PtyDaemonTranscriptSearchHit[]> {
    return this.requestRpc<PtyDaemonTranscriptSearchHit[]>({
      type: 'searchTranscripts',
      query: input.query,
      ...(input.claudeRoot ? { claudeRoot: input.claudeRoot } : {}),
      ...(input.codexRoot ? { codexRoot: input.codexRoot } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {})
    }, 10_000)
  }

  async listFiles(root: string, maxFiles?: number): Promise<PtyDaemonSearchFilesListResult> {
    return this.requestRpc<PtyDaemonSearchFilesListResult>({ type: 'listFiles', root, ...(maxFiles !== undefined ? { maxFiles } : {}) }, 10_000)
  }

  async searchFiles(input: { root: string; query: string; caseSensitive?: boolean; isRegex?: boolean; includeIgnored?: boolean; globs?: string[] }): Promise<PtyDaemonSearchWorkspaceResult> {
    return this.requestRpc<PtyDaemonSearchWorkspaceResult>({ type: 'searchFiles', ...input }, 20_000)
  }

  parseShell(line: string): Promise<PtyDaemonParsedShellResult> { return this.requestRpc<PtyDaemonParsedShellResult>({ type: 'parseShell', line }, 2_000) }
  classifyShellRisk(line: string): Promise<PtyDaemonShellRiskResult> { return this.requestRpc<PtyDaemonShellRiskResult>({ type: 'classifyShellRisk', line }, 2_000) }
  redactSecrets(text: string): Promise<PtyDaemonRedactSecretsResult> { return this.requestRpc<PtyDaemonRedactSecretsResult>({ type: 'redactSecrets', text }, 2_000) }
  analyzeSql(sql: string, dialect?: string): Promise<PtyDaemonSqlAnalysisResult> { return this.requestRpc<PtyDaemonSqlAnalysisResult>({ type: 'analyzeSql', sql, ...(dialect ? { dialect } : {}) }, 3_000) }

  async trackProcess(input: {
    groupId: string
    kind: 'terminal' | 'agent' | 'mcp' | string
    label: string
    pid: number
  }, timeoutMs?: number): Promise<{ groupId: string; pid: number }> {
    return this.requestRpc<{ groupId: string; pid: number }>({
      type: 'trackProcess',
      groupId: input.groupId,
      kind: input.kind,
      label: input.label,
      pid: input.pid
    }, timeoutMs)
  }

  async killGroup(groupId: string, timeoutMs?: number): Promise<{ terminated: boolean }> {
    return this.requestRpc<{ terminated: boolean }>({ type: 'killGroup', groupId }, timeoutMs)
  }

  async getResourceUsage(rootPids?: number[]): Promise<PtyDaemonResourceUsageResult> {
    return this.requestRpc<PtyDaemonResourceUsageResult>({ type: 'getResourceUsage', ...(rootPids && { rootPids }) })
  }
}
