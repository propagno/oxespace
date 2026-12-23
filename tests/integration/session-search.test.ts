import Database from 'better-sqlite3'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { SessionSearchIndex, SessionSearchService, discoverTranscripts } from '../../electron/main/services/session-search'
import { buildMatchLadder, parseSessionQuery } from '../../electron/main/services/session-search/query'
import { parseTranscriptLine } from '../../electron/main/services/session-search/transcript'
import { removeTempDir } from '../helpers/removeTempDir'

const CLAUDE_ID = '11111111-1111-4111-8111-111111111111'
const CODEX_ID = '22222222-2222-4222-8222-222222222222'

const claudeLine = (role: 'user' | 'assistant', text: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ type: role, sessionId: CLAUDE_ID, cwd: 'C:\\work\\alpha', timestamp: '2026-10-01T10:00:00Z', message: { role, content: [{ type: 'text', text }] }, ...extra }) + '\n'

const codexMeta = (): string =>
  JSON.stringify({ type: 'session_meta', payload: { id: CODEX_ID, cwd: 'C:\\work\\beta', timestamp: '2026-10-02T10:00:00Z' } }) + '\n'
const codexMessage = (role: 'user' | 'assistant', text: string): string =>
  JSON.stringify({
    type: 'response_item', timestamp: '2026-10-02T10:01:00Z',
    payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] }
  }) + '\n'

describe('transcript parsing', () => {
  test('keeps conversation text and drops tool and injected content', () => {
    expect(parseTranscriptLine('claude', claudeLine('user', 'fix the flaky test'))?.message).toMatchObject({ role: 'user', text: 'fix the flaky test' })
    const toolResult = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'huge output' }] } })
    expect(parseTranscriptLine('claude', toolResult)?.message).toBeNull()
    expect(parseTranscriptLine('claude', claudeLine('user', 'x', { isMeta: true }))?.message).toBeNull()
    expect(parseTranscriptLine('claude', claudeLine('user', '<command-name>/clear</command-name>'))?.message).toBeNull()
    expect(parseTranscriptLine('codex', codexMessage('user', '<environment_context>cwd</environment_context>'))?.message).toBeNull()
    expect(parseTranscriptLine('codex', codexMessage('assistant', 'done'))?.message).toMatchObject({ role: 'assistant', text: 'done' })
    expect(parseTranscriptLine('codex', codexMeta())).toMatchObject({ sessionId: CODEX_ID, cwd: 'C:\\work\\beta' })
    expect(parseTranscriptLine('claude', '{torn')).toBeNull()
  })
})

describe('query building', () => {
  test('lifts operators, drops stop words and quotes every term', () => {
    const q = parseSessionQuery('repo:alpha "worktree cleanup" the NEAR* AND ("x")')
    expect(q.scopes).toEqual(['alpha'])
    expect(q.terms).toContain('worktree')
    expect(q.terms).not.toContain('the')
    const ladder = buildMatchLadder(['worktree', 'cleanup'])
    expect(ladder.map((l) => l.mode)).toEqual(['phrase', 'all', 'any'])
    expect(ladder[0].match).toBe('"worktree cleanup"')
    expect(ladder[1].match).toBe('"worktree" AND "cleanup"*')
  })
})

describe('SessionSearchIndex', () => {
  let home: string
  let claudeRoot: string
  let codexRoot: string
  let index: SessionSearchIndex
  let claudeFile: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'oxe-search-'))
    claudeRoot = join(home, 'claude', 'projects')
    codexRoot = join(home, 'codex', 'sessions')
    mkdirSync(join(claudeRoot, 'C--work-alpha', 'subagents'), { recursive: true })
    mkdirSync(join(codexRoot, '2026', '10', '02'), { recursive: true })

    claudeFile = join(claudeRoot, 'C--work-alpha', `${CLAUDE_ID}.jsonl`)
    writeFileSync(claudeFile, claudeLine('user', 'please refactor the worktree cleanup scanner') + claudeLine('assistant', 'Refactored scanner into smaller modules'))
    writeFileSync(
      join(claudeRoot, 'C--work-alpha', 'subagents', 'sub.jsonl'),
      claudeLine('user', 'subagent secret zebra phrase')
    )
    writeFileSync(
      join(codexRoot, '2026', '10', '02', `rollout-2026-10-02T10-00-00-${CODEX_ID}.jsonl`),
      codexMeta() + codexMessage('user', 'investigate the websocket reconnect bug') + codexMessage('assistant', 'The reconnect loop never resets its backoff')
    )
    index = new SessionSearchIndex(':memory:', () => discoverTranscripts(claudeRoot, codexRoot))
  })

  afterEach(() => {
    index.close()
    try { removeTempDir(home) } catch { /* temp */ }
  })

  test('indexes both agents and finds sessions by content with resume commands', () => {
    expect(index.refresh()).toBe(true)
    expect(index.indexedSessions).toBe(2)

    const claude = index.search({ query: 'worktree cleanup' })
    expect(claude.mode).toBe('phrase')
    expect(claude.hits[0]).toMatchObject({ agent: 'claude', sessionId: CLAUDE_ID, resumeCommand: `claude --resume ${CLAUDE_ID}` })
    expect(claude.hits[0].snippet).toMatch(/\[/)

    const codex = index.search({ query: 'backoff reconnect' })
    expect(codex.hits[0]).toMatchObject({ agent: 'codex', sessionId: CODEX_ID, resumeCommand: `codex resume ${CODEX_ID}`, role: 'assistant' })
  })

  test('never indexes subagent transcripts', () => {
    index.refresh()
    expect(index.search({ query: 'zebra' }).hits).toHaveLength(0)
  })

  test('falls back from phrase to all-terms to any-term', () => {
    index.refresh()
    expect(index.search({ query: 'scanner worktree' }).mode).toBe('all')
    const any = index.search({ query: 'scanner kubernetes' })
    expect(any.mode).toBe('any')
    expect(any.hits[0].sessionId).toBe(CLAUDE_ID)
  })

  test('scopes by cwd, agent and repo: operator', () => {
    index.refresh()
    expect(index.search({ query: 'reconnect', cwd: 'C:\\work\\alpha' }).hits).toHaveLength(0)
    expect(index.search({ query: 'reconnect', cwd: 'C:\\work\\beta' }).hits).toHaveLength(1)
    expect(index.search({ query: 'scanner', agent: 'codex' }).hits).toHaveLength(0)
    expect(index.search({ query: 'repo:beta reconnect' }).hits).toHaveLength(1)
    expect(index.search({ query: 'repo:alpha reconnect' }).hits).toHaveLength(0)
  })

  test('schedules each path once and replaces old FTS rows on a same-size rewrite', () => {
    const sources = discoverTranscripts(claudeRoot, codexRoot)
    const disk = join(home, 'duplicate.sqlite')
    const cache = new SessionSearchIndex(disk, () => [...sources, ...sources])
    const inspect = new Database(disk)
    const count = () => inspect.prepare('SELECT COUNT(*) AS n FROM fts WHERE path = ?').get(claudeFile)
    try {
      expect(cache.refresh()).toBe(true)
      expect(count()).toEqual({ n: 2 })
      inspect.prepare('UPDATE files SET mtime_ms = 0 WHERE path = ?').run(claudeFile)
      writeFileSync(claudeFile, claudeLine('user', 'please refactor the worktree updated scanner') +
        claudeLine('assistant', 'Refactored scanner into smaller modules'))
      expect(cache.refresh()).toBe(true)
      expect(count()).toEqual({ n: 2 })
      expect(cache.search({ query: 'cleanup' }).hits).toHaveLength(0)
      expect(cache.search({ query: 'updated' }).hits[0].messageCount).toBe(2)
    } finally { inspect.close(); cache.close() }
  })

  test('is incremental: appended lines are found, existing ones are not duplicated', () => {
    index.refresh()
    appendFileSync(claudeFile, claudeLine('user', 'now add telemetry for the quasar module'))
    index.refresh()
    expect(index.search({ query: 'quasar' }).hits).toHaveLength(1)
    expect(index.search({ query: 'worktree cleanup' }).hits).toHaveLength(1)
    expect(index.search({ query: 'quasar' }).hits[0].messageCount).toBe(3)
  })

  test('does not index a torn trailing line until it is complete', () => {
    index.refresh()
    const partial = claudeLine('user', 'unfinished thought about nebula').slice(0, -10)
    appendFileSync(claudeFile, partial)
    index.refresh()
    expect(index.search({ query: 'nebula' }).hits).toHaveLength(0)
    appendFileSync(claudeFile, claudeLine('user', 'unfinished thought about nebula').slice(-10))
    index.refresh()
    expect(index.search({ query: 'nebula' }).hits).toHaveLength(1)
  })

  test('rebuilds a file that was rewritten shorter', () => {
    index.refresh()
    writeFileSync(claudeFile, claudeLine('user', 'brand new conversation about pelican'))
    index.refresh()
    expect(index.search({ query: 'pelican' }).hits).toHaveLength(1)
    expect(index.search({ query: 'worktree cleanup' }).hits).toHaveLength(0)
  })

  test('reports pending blocks until the last complete record is searchable exactly once', () => {
    writeFileSync(claudeFile, claudeLine('assistant', 'abc '.repeat(270)).repeat(900) + claudeLine('user', 'aftermarker'))
    let done = index.refresh()
    for (let pass = 0; !done && pass < 100; pass++) done = index.refresh()
    expect(done).toBe(true)
    expect(index.search({ query: 'aftermarker' }).hits[0]?.messageCount).toBe(901)
    index.refresh()
    expect(index.search({ query: 'aftermarker' }).hits[0]?.messageCount).toBe(901)
  })

  test('advances past a 600 KiB record with a UTF-8 boundary and CRLF', () => {
    const large = claudeLine('user', 'caju ' + '🌊'.repeat(153600)).replace('\n', '\r\n')
    writeFileSync(claudeFile, large + claudeLine('assistant', 'aftermarker'))
    for (let pass = 0; pass < 20 && !index.refresh(); pass++) { /* next slice */ }
    expect(index.search({ query: 'aftermarker' }).hits[0]?.messageCount).toBe(2)
    expect(index.search({ query: 'caju' }).hits).toHaveLength(1)
  })

  test('waits on an incomplete long line and resumes when the writer appends the newline', () => {
    const text = claudeLine('user', 'maracaju ' + 'x'.repeat(620000))
    writeFileSync(claudeFile, text.slice(0, -1))
    expect(index.refresh()).toBe(true)
    expect(index.search({ query: 'maracaju' }).hits).toHaveLength(0)
    appendFileSync(claudeFile, '\n')
    expect(index.refresh()).toBe(true)
    expect(index.search({ query: 'maracaju' }).hits[0]?.messageCount).toBe(1)
  })

  test('shares small slices fairly and finishes indexing without new keystrokes', async () => {
    writeFileSync(claudeFile, claudeLine('user', 'aracaju '.repeat(200)).repeat(200) + claudeLine('assistant', 'finalmarker'))
    const service = new SessionSearchService(index, { sliceMs: 0 })
    expect(service.search({ query: 'finalmarker' }).indexing).toBe(true)
    await vi.waitFor(() => {
      const result = service.search({ query: 'finalmarker' })
      expect(result.indexing).toBe(false)
      expect(result.hits[0]?.messageCount).toBe(201)
      expect(result.indexedSessions).toBe(2)
    })
  })

  test('excludes the previous provider root before the first query, without dropping the other provider', () => {
    const file = join(home, 'cache.sqlite')
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, 'claude'))
    vi.stubEnv('CODEX_HOME', join(home, 'codex'))
    try {
      const original = new SessionSearchIndex(file)
      try { original.refresh() } finally { original.close() }
      vi.stubEnv('CLAUDE_CONFIG_DIR', join(home, 'other'))
      const switched = new SessionSearchIndex(file)
      try {
        expect(switched.search({ query: 'scanner' }).hits).toEqual([])
        expect(switched.search({ query: 'reconnect' }).hits).toHaveLength(1)
        expect(switched.indexedSessions).toBe(1)
      } finally { switched.close() }
    } finally { vi.unstubAllEnvs() }
  })

  test('retains the previous index when discovery omits a file that still exists', () => {
    index.refresh()
    index.refresh(250, [])
    expect(index.indexedSessions).toBe(2)
  })

  test('shares progressive interest, pauses on expiry and resumes on the next search', () => {
    vi.useFakeTimers()
    const refresh = vi.spyOn(index, 'refresh').mockReturnValue(false)
    const pause = vi.spyOn(index, 'pause')
    const service = new SessionSearchService(index)
    try {
      service.search({ query: 'worktree', progressive: true })
      vi.advanceTimersByTime(3000)
      service.search({ query: 'scanner', progressive: true })
      vi.advanceTimersByTime(2000)
      expect(pause).not.toHaveBeenCalled()
      vi.advanceTimersByTime(2100)
      expect(pause).toHaveBeenCalledTimes(1)
      const calls = refresh.mock.calls.length
      vi.advanceTimersByTime(15000)
      expect(refresh).toHaveBeenCalledTimes(calls)
      refresh.mockRestore()
      service.search({ query: 'worktree', progressive: true })
      vi.runAllTimers()
      expect(index.search({ query: 'worktree' }).hits).toHaveLength(1)
    } finally { service.close(); vi.useRealTimers() }
  })

  test('closing a worker cancels the continuation between two slices', () => {
    vi.useFakeTimers()
    const service = new SessionSearchService(index, { dedicatedWorker: true })
    const refresh = vi.spyOn(index, 'refresh').mockReturnValue(false)
    try {
      service.search({ query: 'worktree' })
      vi.advanceTimersByTime(0)
      expect(refresh).toHaveBeenCalledOnce()
      service.close()
      vi.advanceTimersByTime(100)
      expect(refresh).toHaveBeenCalledOnce()
    } finally { vi.useRealTimers() }
  })

  test('can close a service with an outstanding slice', () => {
    const onRefresh = vi.spyOn(index, 'refresh')
    vi.useFakeTimers()
    try {
      const service = new SessionSearchService(index)
      service.kick()
      service.close()
      vi.runAllTimers()
      expect(onRefresh).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  test('searches oversized Claude text and Codex attachments, including text after an image', () => {
    const large = 'x'.repeat(9 * 1024 * 1024)
    writeFileSync(claudeFile, claudeLine('user', 'maracaju ' + large + ' clippedmarker') + claudeLine('user', 'othermarker'))
    const codex = join(codexRoot, '2026', '10', '02', 'rollout-' + CODEX_ID + '.jsonl')
    writeFileSync(codex, codexMeta() + JSON.stringify({
      type: 'response_item', payload: { type: 'message', role: 'user', content: [
        { type: 'input_image', image_url: 'data:image/png;base64,' + large + ' \\"hiddenmarker' },
        { type: 'input_text', text: 'pitangamarker ação' }
      ] }
    }) + '\r\n')
    expect(index.refresh()).toBe(true)
    expect(index.search({ query: 'maracaju' }).hits[0]?.messageCount).toBe(2)
    expect(index.search({ query: 'othermarker' }).hits[0]?.messageCount).toBe(2)
    expect(index.search({ query: 'pitangamarker' }).hits[0]?.agent).toBe('codex')
    for (const query of ['clippedmarker', 'hiddenmarker']) expect(index.search({ query }).hits).toEqual([])
  })

  test('waits for the newline, rejects malformed escapes beyond the retained prefix and never treats a suffix as a new line', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      writeFileSync(claudeFile, claudeLine('user', 'brokenmarker ' + '🌊'.repeat(2_100_000)).replace('"}]', '\\q"}]').trimEnd())
      expect(index.refresh()).toBe(true)
      expect(warning).not.toHaveBeenCalled()
      appendFileSync(claudeFile, '\n' + claudeLine('user', 'othermarker'))
      expect(index.refresh()).toBe(true)
      expect(index.search({ query: 'brokenmarker' }).hits).toEqual([])
      expect(index.search({ query: 'othermarker' }).hits[0]?.messageCount).toBe(1)
      expect(warning).toHaveBeenCalledTimes(1)
    } finally { warning.mockRestore() }
  })

  test('revisits a skipped large record when upgrading a v1 disk cache', () => {
    const file = join(home, 'upgrade.sqlite3')
    const open = () => new SessionSearchIndex(file, () => discoverTranscripts(claudeRoot, codexRoot))
    writeFileSync(claudeFile, claudeLine('user', 'upgrademarker ' + 'z'.repeat(8 * 1024 * 1024)))
    const prior = open()
    try { expect(prior.refresh()).toBe(true) } finally { prior.close() }
    const db = new Database(file)
    try {
      db.prepare('DELETE FROM fts WHERE path = ?').run(claudeFile)
      db.prepare('UPDATE files SET messages = 0 WHERE path = ?').run(claudeFile)
      db.pragma('user_version = 1')
    } finally { db.close() }
    const upgraded = open()
    try {
      expect(upgraded.search({ query: 'websocket' }).hits).toHaveLength(1)
      expect(upgraded.refresh()).toBe(true)
      expect(upgraded.search({ query: 'upgrademarker' }).hits[0]?.messageCount).toBe(1)
    } finally { upgraded.close() }
  })

  test('rolls back a failed disk slice and retries from the last committed offsets', () => {
    const file = join(home, 'index.sqlite3')
    const disk = new SessionSearchIndex(file, () => discoverTranscripts(claudeRoot, codexRoot))
    const control = new Database(file)
    try {
      control.exec(`CREATE TRIGGER stop_second BEFORE INSERT ON files WHEN (SELECT COUNT(*) FROM files) = 1
        BEGIN SELECT RAISE(ABORT, 'test failure'); END`)
      expect(() => disk.refresh()).toThrow('test failure')
      expect(disk.indexedSessions).toBe(0)
      control.exec('DROP TRIGGER stop_second')
      expect(disk.refresh()).toBe(true)
      expect(disk.indexedSessions).toBe(2)
      expect(disk.search({ query: 'worktree' }).hits[0].messageCount).toBe(2)
    } finally { control.close(); disk.close() }
  })

  test('drops sessions whose transcript disappeared', () => {
    index.refresh()
    rmSync(claudeFile)
    index.refresh()
    expect(index.indexedSessions).toBe(1)
    expect(index.search({ query: 'worktree cleanup' }).hits).toHaveLength(0)
  })

  test('hostile query text cannot break the match expression', () => {
    index.refresh()
    for (const q of ['"', 'NEAR(', 'a AND', '*', '-- DROP', 'x:y', ')(']) {
      expect(() => index.search({ query: q })).not.toThrow()
    }
    expect(index.search({ query: '' }).hits).toEqual([])
  })

  test('the service indexes in the background and reports progress', async () => {
    const service = new SessionSearchService(index, { sliceMs: 50, minIntervalMs: 0 })
    const first = service.search({ query: 'worktree' })
    expect(first.indexing).toBe(true)
    for (let i = 0; i < 100 && index.indexedSessions < 2; i += 1) await new Promise((r) => setTimeout(r, 20))
    expect(service.search({ query: 'worktree' }).hits.length).toBeGreaterThan(0)
  })
})
