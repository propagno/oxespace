// @vitest-environment node
import * as fs from 'node:fs'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { removeTempDir } from '../helpers/removeTempDir'
import { writeAgentFiles } from '../../electron/main/services/conversation/oxe-agents-files'

const failure = vi.hoisted(() => ({ target: '' }))

vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    renameSync: (from: string, to: string) => {
      if (to === failure.target) throw new Error('Simulated write failure')
      return fs.renameSync(from, to)
    }
  }
})

it('rolls back both a replacement and a new file if the last rename fails', () => {
  const root = mkdtempSync(join(tmpdir(), 'oxe-write-'))
  const file = ([name]: string[]) => join(root, name)
  try {
    writeFileSync(join(root, 'BRIEF.md'), 'original')
    writeFileSync(join(root, 'agent.json'), '{}')
    failure.target = join(root, 'agent.json')
    expect(() => writeAgentFiles(fs, [
      [['BRIEF.md'], 'updated'], [['notes.md'], 'new'], [['agent.json'], 'updated']
    ], file)).toThrow('Simulated write failure')
    expect(readFileSync(join(root, 'BRIEF.md'), 'utf8')).toBe('original')
    expect(readFileSync(join(root, 'agent.json'), 'utf8')).toBe('{}')
    expect(readdirSync(root).sort()).toEqual(['BRIEF.md', 'agent.json'])
  } finally {
    failure.target = ''
    removeTempDir(root)
  }
})
