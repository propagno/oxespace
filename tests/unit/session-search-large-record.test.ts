import { describe, expect, it, vi } from 'vitest'
import { LargeRecord } from '../../electron/main/services/session-search/large-record'

function project(input: string, stride: number): string {
  const bytes = Buffer.from(input)
  const record = new LargeRecord(17)
  for (let i = 0; i < bytes.length; i += stride) record.consume(bytes.subarray(i, i + stride))
  expect(record.position).toBe(17 + bytes.length)
  return record.finish()
}

describe('oversized JSONL projection', () => {
  it('preserves the JSON envelope and Unicode across buffer and escape boundaries', () => {
    const value = { id: 'ação', nested: ['𐐀', '"\\\r\t\n', '\u0000', true, null, 42], next: 'caju' }
    const source = JSON.stringify(value)
    for (const stride of [1, 2, 3, 4, 17, 64 * 1024]) expect(project(source, stride)).toBe(source)
  })

  it('never splits a scalar or escape at the retained boundary, including an escaped quote in the tail', () => {
    for (const token of ['🌊', '\\u00e7', '\\"', '\\\\']) {
      const prefix = 'z'.repeat(128 * 1024 - 2)
      const source = '{"data":"' + prefix + token + 'omit\\"suffix","text":"cajá"}'
      const record = JSON.parse(project(source, 65536))
      expect(record).toEqual({ data: prefix + JSON.parse('"' + token + '"'), text: 'cajá' })
    }
  })

  it('rejects an excessive envelope and invalid escapes without exposing input to the log', () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const blob = 'sensitive'.repeat(16000)
      for (const source of [JSON.stringify(Array(9).fill(blob)), '"' + blob + '\\u003G"', '"' + blob + '\t"', '"' + blob]) {
        expect(project(source, 8192)).toBe('')
      }
      expect(warning).toHaveBeenCalledTimes(4)
      expect(JSON.stringify(warning.mock.calls)).not.toContain('sensitive')
    } finally { warning.mockRestore() }
  })
})
