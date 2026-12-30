import { afterEach, describe, expect, it } from 'vitest'
import { openInMemoryDatabase, type AppDatabase } from '../../electron/main/db'
import { claudeArtifactsEnvironment, readClaudeArtifacts, writeClaudeArtifacts } from '../../electron/main/services/conversation/claude-artifacts-setting'

const databases: AppDatabase[] = []
afterEach(() => { for (const db of databases.splice(0)) db.close() })
const open = () => { const db = openInMemoryDatabase(); databases.push(db); return db }

describe('Claude artifacts in OxeChat', () => {
  it('defaults on for missing settings and remembers an explicit opt-out', () => {
    const db = open()
    expect(readClaudeArtifacts(db)).toBe(true)
    expect(writeClaudeArtifacts(db, true)).toBe(true)
    expect(readClaudeArtifacts(db)).toBe(true)
    expect(writeClaudeArtifacts(db, false)).toBe(false)
    expect(readClaudeArtifacts(db)).toBe(false)
  })

  it('refuses anything but on or off, and reads off when the value or the table is unusable', () => {
    const db = open()
    expect(() => writeClaudeArtifacts(db, 'yes')).toThrow('Choose on or off')
    writeClaudeArtifacts(db, true)
    db.prepare("UPDATE thread_settings SET value = 'weird' WHERE key = 'claude_artifacts'").run()
    expect(readClaudeArtifacts(db)).toBe(false)
    db.exec('DROP TABLE thread_settings')
    expect(readClaudeArtifacts(db)).toBe(false)
  })

  it('asks Claude Code for its artifact tools only for Claude, only when on, and keeps a value the person set', () => {
    expect(claudeArtifactsEnvironment('claude', true, {})).toEqual({ CLAUDE_CODE_ARTIFACT: '1' })
    expect(claudeArtifactsEnvironment('claude', false, { CLAUDE_CODE_ARTIFACT: '1' })).toEqual({ CLAUDE_CODE_ARTIFACT: '0' })
    expect(claudeArtifactsEnvironment('codex', true, {})).toEqual({})
    expect(claudeArtifactsEnvironment('antigravity', true, {})).toEqual({})
    expect(claudeArtifactsEnvironment('claude', true, { CLAUDE_CODE_ARTIFACT: '0' })).toEqual({})
  })
})
