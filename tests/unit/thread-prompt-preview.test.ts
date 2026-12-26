// @vitest-environment node
import { expect, it } from 'vitest'
import { promptPreview } from '../../src/components/Threads/promptPreview'
import { composerContentLength, composeMessageWithContext, createChangesContextItem, createPastedTextItem } from '../../shared/types/composer-context'
import { THREAD_MESSAGE_MAX_CHARS } from '../../shared/threadLimits'

function original(text: string, kind: 'prompt' | 'paste') {
  const compact = text.replace(/\s+/g, ' ')
  const preview = kind === 'paste' ? compact.trim() : compact
  return kind === 'paste' && preview.length <= 240 ? preview : preview.slice(0, 240).trimEnd() + '…'
}

it.each(['prompt', 'paste'] as const)('preserves the collapsed %s including whitespace and UTF-16 boundaries', kind => {
  const check = (text: string) => expect(promptPreview(text, kind)).toBe(original(text, kind))
  for (const space of ['', ' ', '\t\r\n', '\u00a0\u2003', '\ufeff', '\u2028', ' '.repeat(5000)]) {
    check(space)
    for (const length of [1, 238, 239, 240, 241, 242, 2048]) {
      const word = 'x'.repeat(length)
      check(space + word + space)
      check(word + space + '🚀 ação')
      check('a' + space + '🚀' + space + word)
    }
  }
  check('x '.repeat(120) + 'y')
  check('😀'.repeat(2000))
  check('Ação\tcom\n  espaços '.repeat(4000))
})

it('counts exact serialized sections without changing deduplication, ordering or the message limit', () => {
  const change = createChangesContextItem()
  const a = createPastedTextItem('a\r\nb')
  const b = createPastedTextItem('🚀')
  const items = [a, change, change, b]
  const blocks = '<pasted_text lines="2" chars="4">\na\r\nb\n</pasted_text>\n\n<pasted_text lines="1" chars="2">\n🚀\n</pasted_text>'
  for (const [draft, expected] of [['   ', '@changes'], ['  Olá ', 'Olá\n\n@changes'], ['@changes, teste', '@changes, teste']]) {
    const message = expected + '\n\n' + blocks
    expect(composeMessageWithContext(draft, items)).toBe(message)
    expect(composerContentLength(draft, items)).toBe(message.length)
  }
  expect(composerContentLength('  a  ', [])).toBe(5)
  expect(composerContentLength('@changes', [change])).toBe(8)
  for (const offset of [-1, 0, 1]) {
    const length = THREAD_MESSAGE_MAX_CHARS + offset
    const draft = 'x'.repeat(length - blocks.length - 2)
    expect(composerContentLength(draft, [a, b])).toBe(length)
    expect(composeMessageWithContext(draft, [a, b])).toHaveLength(length)
  }
})

it.runIf(process.env.OXE_BENCH_PROMPT_PREVIEW === '1')('measures counting while typing with two large pastes', () => {
  const items = [createPastedTextItem('a'.repeat(490000)), createPastedTextItem('b'.repeat(490000))]
  const samples = { joined: [] as number[], counted: [] as number[] }
  for (let round = 0; round < 36; round++) {
    const draft = 'edição ' + round
    const run = {
      joined: () => composeMessageWithContext(draft, items).length,
      counted: () => composerContentLength(draft, items)
    }
    const order = ['joined', 'counted'] as const
    let expected: number | undefined
    for (const key of round % 2 ? [...order].reverse() : order) {
      const start = performance.now()
      const actual = run[key]()
      const elapsed = performance.now() - start
      expected ??= actual
      expect(actual).toBe(expected)
      if (round >= 4) samples[key].push(elapsed)
    }
  }
  console.log('[composer-length]', JSON.stringify(samples))
})

it.runIf(process.env.OXE_BENCH_PROMPT_PREVIEW === '1')('compares collapsed pasted text in alternating order', () => {
  for (const size of [4096, 65536, 999000]) {
    const text = 'Linha de teste com espaços e tabs\t\n'.repeat(Math.ceil(size / 30)).slice(0, size)
    const expected = original(text, 'paste')
    const samples = { original: [] as number[], bounded: [] as number[] }
    for (let round = 0; round < 36; round++) {
      const order = ['original', 'bounded'] as const
      for (const key of round % 2 ? [...order].reverse() : order) {
        const run = key === 'original' ? original : promptPreview
        const start = performance.now()
        const actual = run(text, 'paste')
        const elapsed = performance.now() - start
        expect(actual).toBe(expected)
        if (round >= 4) samples[key].push(elapsed)
      }
    }
    console.log('[prompt-preview]', JSON.stringify({ size, ...samples }))
  }
}, 30_000)
