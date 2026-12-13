import { createHash } from 'node:crypto'
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { AppUpdatePreferences } from '../../shared/types/updater'

// The updater owns preferences, channel watermarks and read-only access to its cached installer.
export function readPreferences(userData: string): unknown {
  return JSON.parse(readFileSync(join(userData, 'update-preferences.json'), 'utf8'))
}

export function savePreferences(userData: string, value: AppUpdatePreferences): void {
  writeFileSync(join(userData, 'update-preferences.json'), JSON.stringify(value, null, 2))
}

const historyFile = (userData: string, version: string) =>
  join(userData, version.includes('-') ? 'update-history-beta.json' : 'update-history-stable.json')

export function readHistory(userData: string, version: string): { version?: unknown; digest?: unknown } | undefined {
  try {
    return JSON.parse(readFileSync(historyFile(userData, version), 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

export function saveHistory(userData: string, version: string, digest: string): void {
  const path = historyFile(userData, version)
  writeFileSync(path + '.tmp', JSON.stringify({ version, digest }), { mode: 0o600 })
  renameSync(path + '.tmp', path)
}

export function installerDigest(file: string, size: number): string {
  const info = lstatSync(file, { bigint: true })
  if (!info.isFile()) throw new Error('Update verification failed: expired or missing installer')
  const fd = openSync(file, 'r')
  try {
    const opened = fstatSync(fd, { bigint: true })
    if (!opened.isFile() || opened.size !== BigInt(size) || opened.dev !== info.dev || opened.ino !== info.ino) {
      throw new Error('Update verification failed: installer size or identity')
    }
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(1024 * 1024)
    let count: number
    while ((count = readSync(fd, buffer)) > 0) hash.update(buffer.subarray(0, count))
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}
