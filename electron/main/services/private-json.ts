import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { readFile, rename, writeFile } from 'node:fs/promises'

/** Writes JSON readable by the owner only (mode 0600), through a temporary file beside it and a rename. */
export async function writePrivateJson(path: string, value: unknown): Promise<void> {
  const temp = `${path}.${randomBytes(8).toString('hex')}.tmp`
  await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  await rename(temp, path)
}

/** Reads a JSON object; a missing file reads as `{}`, any other error is thrown. */
export async function readJson(path: string): Promise<Record<string, unknown>> {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
}

/** Encrypted JSON slots for the bundled stdio relay. Never delete a caller-supplied path. */
export class PrivateMcpFiles {
  private directory?: string
  private readonly slots = new Set<string>()

  relayAvailable(script: string): boolean {
    return existsSync(script)
  }

  reserve(slot: string): string | undefined {
    if (!/^[a-f0-9]{64}$/.test(slot) || (!this.slots.has(slot) && this.slots.size >= 32)) return
    try { this.directory ??= mkdtempSync(join(tmpdir(), 'oxe-mcp-')) } catch { return }
    this.slots.add(slot)
    return join(this.directory, slot)
  }

  dispose(): void {
    if (!this.directory) return
    for (const slot of this.slots) {
      try { unlinkSync(join(this.directory, slot)) } catch { /* cache miss */ }
    }
    try { rmdirSync(this.directory) } catch { /* busy proxy, ciphertext expires with the process key */ }
    this.directory = undefined
    this.slots.clear()
  }
}
