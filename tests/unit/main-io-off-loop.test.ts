// @vitest-environment node
/**
 * OXE-548 · The incident journal's delayed write, an MCP server's `where.exe` lookup and an integration member's branch
 * no longer hold the main loop: each runs as an async operation, kept or serialized so a newer answer wins.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IncidentJournal } from '../../electron/main/services/diagnostics/incident-journal'
import { incidentSubject } from '../../electron/main/services/diagnostics/incident-sink'
import { needsExecutableLookup, resolveExecutable, resolveExecutableAsync } from '../../electron/main/services/mcp-stdio-helpers'
import { knownGitBranch, refreshGitBranch } from '../../electron/main/services/integration.service'
import { removeTempDir } from '../helpers/removeTempDir'

const roots: string[] = []
const fixture = (): string => { const root = mkdtempSync(join(tmpdir(), 'oxe-main-io-')); roots.push(root); return root }
afterEach(() => { vi.useRealTimers(); for (const root of roots.splice(0)) removeTempDir(root) })

describe('the incident journal off the main loop', () => {
  it('opens without a synchronous read and writes a burst once, later, through fs.promises', async () => {
    const file = join(fixture(), 'diagnostics', 'incidents.json')
    const seed = new IncidentJournal(file, { writeDelayMs: 0 })
    seed.record('incident.mcp.quarantined', incidentSubject('server-1'))
    const journal = await IncidentJournal.open(file, { writeDelayMs: 20 })
    expect(journal.list()).toHaveLength(1)
    for (let index = 0; index < 50; index++) journal.record('incident.ipc.handlerFailed', incidentSubject(`channel-${index % 5}`))
    // Nothing written in the call: the file still holds the seed.
    expect(JSON.parse(readFileSync(file, 'utf8')).incidents).toHaveLength(1)
    await vi.waitFor(() => expect(JSON.parse(readFileSync(file, 'utf8')).incidents).toHaveLength(6), { timeout: 5_000 })
    expect(readdirSync(dirname(file))).toEqual(['incidents.json'])
  })

  it('a write started before a flush on quit never lands after it', async () => {
    const file = join(fixture(), 'diagnostics', 'incidents.json')
    const journal = await IncidentJournal.open(file, { writeDelayMs: 1 })
    journal.record('incident.database.busy')
    await new Promise(resolve => setTimeout(resolve, 5)) // the delayed write is now in flight
    journal.record('incident.updater.failed')
    journal.flush() // quit: written at once
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(JSON.parse(readFileSync(file, 'utf8')).incidents.map((item: { code: string }) => item.code).sort()).toEqual(['incident.database.busy', 'incident.updater.failed'])
    expect(readdirSync(dirname(file))).toEqual(['incidents.json'])
  })

  it('keeps the byte cap with one serialization, newest kinds kept', () => {
    let clock = 1_000_000
    const journal = new IncidentJournal(join(fixture(), 'incidents.json'), { writeDelayMs: 0, maxBytes: 4096, now: () => ++clock })
    for (let index = 0; index < 200; index++) journal.record('incident.ipc.handlerFailed', incidentSubject(`c-${index}`))
    expect(Buffer.byteLength(JSON.stringify({ version: 1, incidents: journal.list({ limit: 500 }) }))).toBeLessThanOrEqual(4096)
    expect(journal.list({ limit: 1 })[0].subject).toBe(incidentSubject('c-199'))
  })
})

describe("an MCP server's executable", () => {
  it('needs a where.exe lookup only for a bare name on Windows', () => {
    expect(needsExecutableLookup('npx', 'win32')).toBe(true)
    expect(needsExecutableLookup(String.raw`C:\Program Files\nodejs\npx.cmd`, 'win32')).toBe(false)
    expect(needsExecutableLookup('./bin/server', 'win32')).toBe(false)
    expect(needsExecutableLookup('npx', 'linux')).toBe(false)
  })

  it('resolves like the synchronous lookup, without waiting on it', async () => {
    const env = { ...process.env }
    await expect(resolveExecutableAsync('  node  ', env)).resolves.toBe(resolveExecutable('node', env))
  })

  it.skipIf(process.platform !== 'win32')('on Windows finds cmd.exe through where.exe and keeps the answer', async () => {
    const env = { ...process.env }
    const first = await resolveExecutableAsync('cmd', env)
    expect(first.toLowerCase()).toMatch(/cmd\.exe$/)
    const started = performance.now()
    await expect(resolveExecutableAsync('cmd', env)).resolves.toBe(first)
    expect(performance.now() - started).toBeLessThan(20) // the kept answer, no second where.exe
  })
})

describe("an integration member's branch", () => {
  it('answers from what was read, and reads it in the background', async () => {
    const repo = join(fixture(), 'repo')
    mkdirSync(repo)
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(repo) }, stdio: 'ignore' })
    git('init', '-q', '-b', 'feature/io')
    writeFileSync(join(repo, 'a.txt'), 'a\n'); git('add', '-A'); git('commit', '-qm', 'one')
    expect(knownGitBranch(repo)).toBeNull() // not read yet: no git ran in the call
    await refreshGitBranch(repo)
    expect(knownGitBranch(repo)).toBe('feature/io')
  })
})
