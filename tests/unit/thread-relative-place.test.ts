// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { resolveThreadPath } from '../../electron/main/services/conversation/thread-path-resolver'

it('rebases sibling links only within registered places', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'thread-links-'))
  try {
    const rootPath = join(dir, 'project')
    const path = join(dir, 'audit')
    mkdirSync(rootPath)
    mkdirSync(path)
    writeFileSync(join(path, 'status.json'), '{}')
    writeFileSync(join(dir, 'private.log'), 'private')
    const context = { thread: { rootPath }, turnCwd: null, places: [{ id: 'tree', path, kind: 'worktree' as const, firstSeenAt: 1, lastWriteAt: null }] }
    expect(await resolveThreadPath(context, '../audit/status.json')).toMatchObject({ kind: 'found', placeId: 'tree', path: join(path, 'status.json') })
    expect(await resolveThreadPath(context, '../private.log')).toMatchObject({ kind: 'missing' })
    expect(await resolveThreadPath({ ...context, places: [] }, '../audit/status.json')).toMatchObject({ kind: 'missing' })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
