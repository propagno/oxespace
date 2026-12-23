import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { WorkspaceService } from '../../electron/main/services/workspace.service'
import { PaneAgentSessions } from '../../electron/main/services/agent-state/pane-sessions'
import { planPaneResume } from '../../electron/main/services/agent-state/pane-resume'
import { claudeTranscriptsOnDisk } from '../../electron/main/services/agent-state/native-session-files'
import { encodeClaudeProjectPath } from '../../electron/main/services/usage/claude-project-path'
import { removeTempDir } from '../helpers/removeTempDir'

/**
 * OXE-565 · A Claude pane that never got a message came back after a restart with the orange "Not resumed" badge and
 * "the earlier session is no longer on disk": main names the session at launch (`--session-id`), and Claude writes the
 * transcript only with the first message. At quit, a session Claude never wrote is forgotten, so the pane starts fresh
 * and quiet. A transcript that existed and was deleted later still says "not resumed" (S2).
 */
const A = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'
const B = '019a5c1e-7b2d-7c3e-9f00-112233445566'
let dir: string
let projects: string
let root: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'oxe-565-'))
  projects = join(dir, 'claude', 'projects')
  root = join(dir, 'repo')
  mkdirSync(root)
})
afterEach(() => removeTempDir(dir))

const transcript = (id: string, folder = encodeClaudeProjectPath(root)): void => {
  mkdirSync(join(projects, folder), { recursive: true })
  writeFileSync(join(projects, folder, `${id}.jsonl`), '{}\n')
}
const deps = { allowed: () => true, exists: async () => false }

describe('OXE-565 · a session that never had a conversation is not "not resumed"', () => {
  test('sessão atribuída sem transcript não vira notResumed', async () => {
    const db = openInMemoryDatabase()
    try {
      const pane = new WorkspaceService(db).create({ rootPath: root, layout: '1x1', autoStart: false }).panes[0]
      const sessions = new PaneAgentSessions(db)
      sessions.record(pane.id, 'claude', A, 'launch')
      sessions.watchUnwritten(pane.id, A)
      // The app quits before anyone wrote to Claude.
      sessions.forgetUnwritten(ids => claudeTranscriptsOnDisk(ids, projects))
      expect(sessions.current(pane.id)).toBeNull()
      const next = new PaneAgentSessions(db)
      const plan = await planPaneResume(next.take(pane.id, true), { agentCommand: 'claude' }, root, deps)
      expect(plan.status).toEqual({ outcome: 'nothingRecorded' })
      expect(plan.extraArgs).toEqual([])
    } finally { db.close() }
  })

  test('a session with a transcript (any project folder) is kept, so its pane resumes or says why not', () => {
    const db = openInMemoryDatabase()
    try {
      const ws = new WorkspaceService(db).create({ rootPath: root, layout: '1x2', autoStart: false })
      const [one, two] = ws.panes
      const sessions = new PaneAgentSessions(db)
      sessions.record(one.id, 'claude', A, 'launch'); sessions.watchUnwritten(one.id, A)
      sessions.record(two.id, 'claude', B, 'hook'); sessions.watchUnwritten(two.id, B)
      transcript(A)
      transcript(B, 'C--Users-RUNNER-1-repo')
      sessions.forgetUnwritten(ids => claudeTranscriptsOnDisk(ids, projects))
      expect(sessions.current(one.id)?.sessionId).toBe(A)
      expect(sessions.current(two.id)?.sessionId).toBe(B)
    } finally { db.close() }
  })

  test('a pane that moved on to another session is left alone, and no projects folder means nothing was written', () => {
    const db = openInMemoryDatabase()
    try {
      const pane = new WorkspaceService(db).create({ rootPath: root, layout: '1x1', autoStart: false }).panes[0]
      const sessions = new PaneAgentSessions(db)
      sessions.record(pane.id, 'claude', A, 'launch'); sessions.watchUnwritten(pane.id, A)
      sessions.record(pane.id, 'claude', B, 'hook')
      sessions.forgetUnwritten(() => new Set())
      expect(sessions.current(pane.id)?.sessionId).toBe(B)
      expect(claudeTranscriptsOnDisk([A, B], join(dir, 'missing'))).toEqual(new Set())
      expect(claudeTranscriptsOnDisk(['not-a-uuid'], projects)).toEqual(new Set())
    } finally { db.close() }
  })
})
