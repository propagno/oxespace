// @vitest-environment node
import { channel } from 'node:diagnostics_channel'
import { expect, it } from 'vitest'
import { observeLaunch } from '../../electron/main/services/conversation/chat-timing'

it('correlates concurrent launches without thread data and ignores late completions', () => {
  const records: unknown[] = []
  const stream = channel('oxespace.chat.launch')
  const capture = (record: unknown) => { records.push(record) }
  stream.subscribe(capture)
  try {
    const first = observeLaunch(), second = observeLaunch()
    first('prepared')
    second('failed')
    first('persisted')
    first('acknowledged')
    second('checked')
    const sample = (id: number, sequence: number, stage: string) => ({ id, sequence, stage, elapsedMs: expect.any(Number) })
    expect(records).toEqual([sample(1, 1, 'prepared'), sample(2, 1, 'failed'), sample(1, 2, 'persisted'), sample(1, 3, 'acknowledged')])
  } finally {
    stream.unsubscribe(capture)
  }
})
