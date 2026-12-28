import { expect, it } from 'vitest'
import { replayOutput } from '../../src/components/Terminal/replayOutput'

it('does not answer old cursor requests while replaying a terminal prompt', () => {
  const prompt = '\x1b[32mPS> \x1b[0m'
  expect(replayOutput('\x1b[6n' + prompt + '\x1b[?6n\x1b[6n')).toBe(prompt)
  expect(replayOutput('echo [6n\r\n\x1b[6A')).toBe('echo [6n\r\n\x1b[6A')
})
