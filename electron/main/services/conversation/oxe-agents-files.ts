import { randomUUID } from 'node:crypto'
type AgentFileIO = Pick<typeof import('node:fs'), 'constants' | 'copyFileSync' | 'existsSync' | 'renameSync' | 'rmSync' | 'writeFileSync'>
import { MAX_CUSTOM_AGENT_BYTES } from '../../../../shared/types/custom-agents'

export interface AgentRevision { agentId: string; updatedAt: string }

/** Compare the persisted record before a synchronous edit, including edits in the same clock tick. */
export function nextAgentTimestamp(current: { id: string; updatedAt: string }, expected?: AgentRevision): string {
  if (expected !== undefined && (expected.agentId !== current.id || expected.updatedAt !== current.updatedAt)) {
    throw new Error('STALE_REVISION')
  }
  return new Date(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)).toISOString()
}

export type AgentWrite = [segments: string[], content: string]
type Staged = { path: string; temp: string; backup?: string; installed: boolean }

/**
 * Prepare the entire mutation before replacing any file. A synchronous failure
 * rolls back installed files in reverse order. This is not a crash journal.
 */
export function writeAgentFiles(
  io: AgentFileIO,
  writes: AgentWrite[],
  target: (segments: string[]) => string
): void {
  const { constants, copyFileSync, existsSync, renameSync, rmSync, writeFileSync } = io
  const keys = new Set<string>()
  for (const [segments, content] of writes) {
    const key = segments.join('/').toLowerCase()
    if (keys.has(key)) throw new Error('Duplicate agent file or skill')
    keys.add(key)
    if (Buffer.byteLength(content, 'utf8') > MAX_CUSTOM_AGENT_BYTES) {
      throw new Error('File exceeds maximum allowed size (' + MAX_CUSTOM_AGENT_BYTES + ' bytes)')
    }
  }

  const staged: Staged[] = []
  try {
    const targets = writes.map(([segments]) => target(segments))
    for (const [index, path] of targets.entries()) {
      const temp = path + '.' + randomUUID()
      const entry: Staged = { path, temp, installed: false }
      staged.push(entry)
      writeFileSync(temp, writes[index][1], { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      if (existsSync(path)) {
        const backup = temp + '.bak'
        copyFileSync(path, backup, constants.COPYFILE_EXCL)
        entry.backup = backup
      }
    }
    for (const entry of staged) {
      renameSync(entry.temp, entry.path)
      entry.installed = true
    }
  } catch (error) {
    let rollbackFailed = false
    for (const entry of staged.reverse()) {
      if (!entry.installed) continue
      try {
        if (entry.backup) renameSync(entry.backup, entry.path)
        else rmSync(entry.path, { force: true })
      } catch {
        // Retain this backup for manual recovery instead of discarding user data.
        entry.backup = undefined
        rollbackFailed = true
      }
    }
    if (rollbackFailed) throw new Error('Agent update failed and could not be fully restored. Inspect the agent backups.', { cause: error })
    throw error
  } finally {
    for (const entry of staged) {
      try {
        if (!entry.installed) rmSync(entry.temp, { force: true })
        if (entry.backup) rmSync(entry.backup, { force: true })
      } catch { /* Cleanup must not obscure whether the update committed. */ }
    }
  }
}
