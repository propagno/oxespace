// @vitest-environment jsdom
import { describe, expect, test } from 'vitest'
import { escapeSequenceEnd, reportPaneActivity, safeTerminalTail, splitTrailingEscape } from '../../src/components/Terminal/terminalActivityTail'
import { stripTerminalControl } from '../../src/utils/paneDisplay'

describe('OXE-564 · the pane activity never gets half an escape sequence', () => {
  const draw = (row: number) => `\x1b[${row};1H├── item ${row} \x1b[38;2;120;200;80mok\x1b[0m`

  test('a tail cut inside a CSI starts after it, so the title shows no `;1H├──` debris', () => {
    const raw = Array.from({ length: 40 }, (_, i) => draw(i + 10)).join('')
    for (let max = 60; max <= 512; max += 7) {
      const tail = safeTerminalTail(raw, max)
      expect(tail.length).toBeLessThanOrEqual(max)
      expect(stripTerminalControl(tail)).not.toMatch(/^[\d;]+[Hm]|;\d*H|\[\d/)
    }
  })

  test('escape sequences end where xterm ends them; OSC by BEL or ST; unterminated ones are -1', () => {
    expect(escapeSequenceEnd('\x1b[12;1Hx', 0)).toBe(7)
    expect(escapeSequenceEnd('\x1b]0;title\x07x', 0)).toBe(10)
    expect(escapeSequenceEnd('\x1b]8;;https://a\x1b\\x', 0)).toBe(16)
    expect(escapeSequenceEnd('\x1b(Bx', 0)).toBe(3)
    expect(escapeSequenceEnd('\x1b[12;', 0)).toBe(-1)
    expect(escapeSequenceEnd('\x1b]0;title', 0)).toBe(-1)
    expect(escapeSequenceEnd('\x1b[0m', 0)).toBe(4)
    expect(splitTrailingEscape('abc\x1b[0m')).toEqual(['abc\x1b[0m', ''])
    expect(splitTrailingEscape('abc\x1b[12;')).toEqual(['abc', '\x1b[12;'])
    expect(splitTrailingEscape('abc\x1b[12;1H')).toEqual(['abc\x1b[12;1H', ''])
  })

  test('a sequence split across two PTY chunks is carried, and a tail never starts on half a surrogate pair', () => {
    const seen: string[] = []
    const update = (_: string, data: string) => { seen.push(data) }
    reportPaneActivity('p1', 'hello \x1b[3', update)
    reportPaneActivity('p1', '8;5;2mgreen\x1b[0m ├── done', update)
    const text = seen.map(stripTerminalControl).join('')
    expect(text).toBe('hello green ├── done')

    const emoji = '😀'.repeat(300)
    const tail = safeTerminalTail(emoji, 101)
    expect(tail.charCodeAt(0)).toBeGreaterThanOrEqual(0xd800)
    expect(tail.charCodeAt(0)).toBeLessThan(0xdc00)
  })
})
