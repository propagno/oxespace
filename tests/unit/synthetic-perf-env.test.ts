// @vitest-environment node
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { seedSearchHistory } from '../../e2e/helpers/search-fixture'
import { parseTranscriptLine } from '../../electron/main/services/session-search/transcript'
import { syntheticPerfEnv } from '../../e2e/helpers/perf-profile'

describe('synthetic performance profiles', () => {
  let root: string
  let db: string
  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'oxe-isolation-')))
    db = join(root, 'oxespace.sqlite3')
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('separates native transcript discovery from the parent account even with mixed-case aliases', () => {
    const home = join(tmpdir(), 'external-account')
    vi.stubEnv('CODEX_HOME', home)
    vi.stubEnv('CLAUDE_CONFIG_DIR', home)
    const env = syntheticPerfEnv({
      OXESPACE_DB_PATH: db, CODEX_HOME: home, CLAUDE_CONFIG_DIR: home, codex_home: home,
      claude_config_dir: home, OXE_CHAT_LIVE: 'codex', OXE_RESOURCE_LOAD: 'claude',
      OXESPACE_MCP_TOKEN: 'fake', OpenAI_API_KEY: 'fake', anthropic_auth_token: 'fake', TZ: 'UTC'
    })
    expect(env).toEqual({
      OXESPACE_DB_PATH: db, TZ: 'UTC', CODEX_HOME: join(root, 'codex-home'),
      CLAUDE_CONFIG_DIR: join(root, 'claude-config')
    })
    expect(process.env.CODEX_HOME).toBe(home)
    expect(syntheticPerfEnv(env)).toEqual(env)
  })

  it('anchors default provider directories to the real temporary profile when TEMP has an alias', () => {
    const profile = join(root, 'expanded')
    const alias = join(root, 'short')
    mkdirSync(profile)
    symlinkSync(profile, alias, 'junction')
    const env = syntheticPerfEnv({ OXESPACE_DB_PATH: join(alias, 'db.sqlite3') })
    expect(env.CODEX_HOME).toBe(join(profile, 'codex-home'))
    expect(env.CLAUDE_CONFIG_DIR).toBe(join(profile, 'claude-config'))
    expect(() => syntheticPerfEnv({ ...env, CODEX_HOME: join(root, 'unrelated') })).toThrow(/outside/)
  })

  it('supports pre-seeded accounts in the same disposable tree as a nested database', () => {
    const dir = join(root, 'data')
    mkdirSync(dir)
    const env = { OXESPACE_DB_PATH: join(dir, 'db.sqlite3'), CODEX_HOME: join(root, 'home', '.codex'), CLAUDE_CONFIG_DIR: join(root, 'home', '.claude') }
    expect(syntheticPerfEnv(env, root)).toEqual(env)
    expect(() => syntheticPerfEnv(env)).toThrow(/outside/)
    expect(() => syntheticPerfEnv(env, tmpdir())).toThrow(/outside/)
  })

  it('generates private fixtures with a searchable final message beyond the first 512 KiB for both providers', () => {
    const env = syntheticPerfEnv({ OXESPACE_DB_PATH: db })
    const bytes = seedSearchHistory(root, 50)
    expect(bytes).toBeGreaterThan(1_500_000)
    const dirs = {
      claude: join(env.CLAUDE_CONFIG_DIR!, 'projects', 'synthetic'),
      codex: join(env.CODEX_HOME!, 'sessions', '2026', '10', '02')
    }
    for (const agent of ['claude', 'codex'] as const) {
      const dir = dirs[agent]
      const files = readdirSync(dir).sort()
      expect(files).toHaveLength(25)
      const data = readFileSync(join(dir, files[0]), 'utf8')
      expect(data.indexOf('aftermarker')).toBeGreaterThan(512 * 1024)
      expect(parseTranscriptLine(agent, data.trimEnd().split('\n').at(-1)!)?.message?.text).toBe('aftermarker')
    }
  })

  it('refuses provider paths escaping through an existing junction before creating any fixtures there', () => {
    const target = join(root, 'external')
    const fixture = join(root, 'fixture')
    mkdirSync(target)
    mkdirSync(fixture)
    const fakeHome = join(fixture, 'config')
    symlinkSync(target, fakeHome, 'junction')
    const vars = { OXESPACE_DB_PATH: join(fixture, 'db.sqlite3') }
    expect(() => syntheticPerfEnv({ ...vars, CODEX_HOME: join(fakeHome, 'codex') })).toThrow(/Unsafe/)
    const projects = join(fixture, 'claude-config', 'projects')
    symlinkSync(target, projects, 'junction')
    expect(() => syntheticPerfEnv(vars)).toThrow(/transcript/)
    symlinkSync(target, join(fixture, 'user-data'), 'junction')
    expect(() => syntheticPerfEnv(vars)).toThrow(/userData/)
  })
})
