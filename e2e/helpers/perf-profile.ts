import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { withoutLiveApp } from './live-app-env'

function profileDirectory(dbPath: string | undefined): string {
  if (!dbPath || !isAbsolute(dbPath)) throw new Error('Packaged performance tests require an isolated OXESPACE_DB_PATH')
  // Windows runners can expose TEMP in 8.3 form while the launcher passes
  // the expanded name. Compare both directories using the same native resolver.
  const profile = realpathSync.native(dirname(dbPath))
  const rel = relative(realpathSync.native(tmpdir()), profile)
  if (!rel || isAbsolute(rel) || rel.split(sep)[0] === '..') throw new Error('Expected a temporary performance profile')
  return profile
}

// A packaged baseline shares the installed app's updater cache even with
// --user-data-dir. Prevent install-on-quit before Electron can start.
export function preparePerfProfile(dbPath: string | undefined): string {
  const profile = profileDirectory(dbPath)
  const file = join(profile, 'update-preferences.json')
  try {
    writeFileSync(file, JSON.stringify({ mode: 'off', pinnedVersion: null, channel: 'stable' }), { flag: 'wx' })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    if (!lstatSync(file).isFile() || JSON.parse(readFileSync(file, 'utf8'))?.mode !== 'off') {
      throw new Error('Refusing to run packaged performance tests with updates enabled', { cause: error })
    }
  }
  return profile
}

const PRIVATE_ENV = /^(?:CODEX_HOME|CLAUDE_CONFIG_DIR|OPENAI_API_KEY|ANTHROPIC_(?:API_KEY|AUTH_TOKEN)|CLAUDE_CODE_OAUTH_TOKEN|CODEX_API_KEY|OXE_CHAT_LIVE|OXE_RESOURCE_LOAD|OXE_CHAT_PROBE|OXESPACE_DB_PATH)$/i

function within(root: string, path: string): string {
  const rel = relative(root, path)
  if (!isAbsolute(path) || !rel || isAbsolute(rel) || rel.split(sep)[0] === '..') {
    throw new Error('Synthetic search fixture is outside the disposable profile')
  }
  return rel
}

// The Electron profile does not control transcript discovery. Pin both roots before launching
// the child, even if the parent has a real account or a live benchmark switch in its environment.
export function syntheticPerfEnv(env: NodeJS.ProcessEnv, fixtureRoot?: string): Record<string, string> {
  const dbPath = env.OXESPACE_DB_PATH
  if (!dbPath) throw Error('Missing synthetic database path')
  const profile = profileDirectory(dbPath)
  const userData = lstatSync(join(profile, 'user-data'), { throwIfNoEntry: false })
  if (userData && !userData.isDirectory()) throw Error('Unsafe synthetic userData')
  for (const file of [dbPath, join(profile, 'oxespace.sqlite3'), join(profile, 'session-search.sqlite3'), join(profile, 'user-data', 'session-search.sqlite3')]) {
    const entry = lstatSync(file, { throwIfNoEntry: false })
    if (entry && !entry.isFile()) throw Error('Unsafe synthetic database')
  }
  const root = fixtureRoot ? realpathSync.native(fixtureRoot) : profile
  if (fixtureRoot) {
    within(realpathSync.native(tmpdir()), root)
    if (root !== profile) within(root, profile)
  }

  const home = (key: 'CODEX_HOME' | 'CLAUDE_CONFIG_DIR', name: string, child: string): string => {
    const supplied = env[key]
    // TEMP can use an 8.3 alias. Compare paths in the same spelling, then walk
    // only the verified relative segments from the canonical directory below.
    const base = fixtureRoot ?? dirname(dbPath)
    const path = supplied && supplied !== process.env[key] ? supplied : join(base, name)
    // Reject junctions in a fixture path before mkdir can write through one.
    let dir = root
    for (const segment of within(base, path).split(sep)) {
      dir = join(dir, segment)
      if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir)
      if (!lstatSync(dir).isDirectory()) throw Error('Unsafe synthetic provider directory')
    }
    const data = lstatSync(join(dir, child), { throwIfNoEntry: false })
    if (data && !data.isDirectory()) throw Error('Unsafe synthetic transcript root')
    return dir
  }

  return {
    ...Object.fromEntries(Object.entries(withoutLiveApp(env)).filter((entry): entry is [string, string] => entry[1] !== undefined && !PRIVATE_ENV.test(entry[0]))),
    OXESPACE_DB_PATH: dbPath,
    CLAUDE_CONFIG_DIR: home('CLAUDE_CONFIG_DIR', 'claude-config', 'projects'),
    CODEX_HOME: home('CODEX_HOME', 'codex-home', 'sessions')
  }
}
