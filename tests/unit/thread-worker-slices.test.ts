// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { parseThreadMarkdown } from '../../src/components/Threads/threadRenderCore'
import { parseLiteralTable, parseShortTable } from '../../src/components/Threads/threadMarkdownParse'
import { slicedTable } from '../../src/workers/threadTable'

const header = '| Região | Nota | Tempo |\n| :--- | :---: | ---: |\n'
const rows = Array.from({ length: 257 }, (_, i) =>
  '| **Ação** 🌵 ' + i + ' | ' + (i % 3 ? '`App.tsx`' : 'www.example.com') + ' | ' + i + ' ms |')

describe('cooperative GFM worker', () => {
  it.each([128, 129, 257])('produces the canonical tree, including separators at boundaries (%i rows)', async n => {
    const text = header + rows.slice(0, n).join('\n') + (n % 2 ? '\n' : '')
    const sliced = slicedTable(text)
    expect(sliced).toBeDefined()
    expect(await sliced).toEqual(parseThreadMarkdown(text))
  })

  it('keeps references, escapes, math, mixed blocks and incomplete rows together', () => {
    const text = header + rows.join('\n')
    for (const extra of ['\n| [link][id] |', '\n| a\\|b |', '\n| $a$ |', '\n\nheading', '\n| part', '\n| ' + 'a'.repeat(512) + '|']) {
      expect(slicedTable(text + extra)).toBeUndefined()
    }
    expect(slicedTable('intro\n\n' + text)).toBeUndefined()
    expect(slicedTable(text.replaceAll('\n', '\r\n'))).toBeUndefined()
  })

  it('falls back to the original parser for a malformed delimiter', async () => {
    const text = '| a | b |\n| -- invalid |\n' + rows.join('\n')
    expect(await slicedTable(text)).toEqual(parseThreadMarkdown(text))
  })
})

describe('literal table cells', () => {
  it('matches GFM for deterministic combinations of accents, punctuation, paths, numbers and empty cells', () => {
    const values = ['', '   ', 'café', 'São  Luís', 'Água', '42.1%', '12 ms', '2026-04-01', 'A/B', '2,5',
      '東京', 'src/component-1.tsx', 'fotos/praia.png', '3 + 4', '(1)', 'dev-42', 'العربية']
    for (const title of [header, '| **A** | B | C |\n|---|---|---|\n']) {
      const lines = values.flatMap((v, i) => values.map((w, j) =>
        '| ' + v + ' |' + w + '| ' + values[(i + j) % values.length] + '|'))
      const actual = parseLiteralTable(title, lines)
      expect(actual).toBeDefined()
      expect(actual).toEqual(parseThreadMarkdown(title + lines.join('\n')))
    }
  })

  it('only accelerates complete, bounded, literal tables on the UI thread', () => {
    const row = '| foto.png | 100% | 12 ms |\n'
    for (const end of ['', '\n']) {
      const text = header + row.repeat(40).trimEnd() + end
      const tree = parseShortTable(text)
      expect(tree).toBeDefined()
      expect(tree).toEqual(parseThreadMarkdown(text))
    }
    for (const end of ['| part', '\nheading', '| [url](https://example.com) | x | x |', '| $x$ | y | z |']) {
      expect(parseShortTable(header + row.repeat(40) + end)).toBeUndefined()
    }
    expect(parseShortTable(header + row.repeat(120))).toBeUndefined()
    expect(parseShortTable(header + row.repeat(400))).toBeUndefined()
  })

  it('keeps structure and mentions when crossing from literal to rich slices', async () => {
    const lines = Array.from({ length: 258 }, (_, i) =>
      '| src/test-' + i + '.tsx | ' + (i === 64 ? '**bold**' : i === 255 ? 'demo.mp4' : 'ok') + ' | 12 ms |')
    const text = header + lines.join('\n') + '\n'
    expect(await slicedTable(text)).toEqual(parseThreadMarkdown(text))
  })

  it('hands ambiguous or rich input back to the general parser', () => {
    for (const value of ['www.site.org', 'WWW.ORG', 'https://example.org', 'a@b.net', '<i>', '&amp;', '__x__',
      '~a~', '*a*', '[link]', '\\|', 'a\tb', 'a\nb', 'a\u0000b', 'a b', '$x$', 'a|b']) {
      expect(parseLiteralTable(header, ['| A | ' + value + ' | 2 |']), value).toBeUndefined()
    }
    expect(parseLiteralTable(header, ['| a | b |'])).toBeUndefined()
    expect(parseLiteralTable(header, ['a | b | c'])).toBeUndefined()
    expect(parseLiteralTable('a\n', ['| a |'])).toBeUndefined()
  })
})
