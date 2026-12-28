import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { exportDraft } from '../../electron/main/ipc/export-draft'

it('rejects paths and oversized input before asking the person for a destination', async () => {
  const pick = vi.fn()
  await expect(exportDraft({ filePath: 'test' }, pick)).rejects.toThrow('Invalid draft')
  expect(await exportDraft('á'.repeat(1024 * 1024 + 1), pick)).toBe('too-large')
  expect(pick).not.toHaveBeenCalled()
  expect(await exportDraft('', async () => undefined)).toBe('cancelled')
})

it('saves UTF-8 once without overwriting an existing file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'oxe-draft-'))
  const path = join(dir, 'draft.txt')
  try {
    expect(await exportDraft('Olá 🌵', async () => path)).toBe('saved')
    expect(await exportDraft('replace', async () => path)).toBe('exists')
    expect(await readFile(path, 'utf8')).toBe('Olá 🌵')
  } finally { await rm(dir, { recursive: true, force: true }) }
})
