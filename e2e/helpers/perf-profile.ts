import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'

// A packaged baseline shares the installed app's updater cache even with
// --user-data-dir. Prevent install-on-quit before Electron can start.
export function preparePerfProfile(dbPath: string | undefined): string {
  if (!dbPath || !isAbsolute(dbPath)) throw new Error('Packaged performance tests require an isolated OXESPACE_DB_PATH')
  // Windows runners can expose TEMP in 8.3 form while the launcher passes
  // the expanded name. Compare both directories using the same native resolver.
  const profile = realpathSync.native(dirname(dbPath))
  const rel = relative(realpathSync.native(tmpdir()), profile)
  if (!rel || isAbsolute(rel) || rel.split(sep)[0] === '..') throw new Error('Expected a temporary performance profile')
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
