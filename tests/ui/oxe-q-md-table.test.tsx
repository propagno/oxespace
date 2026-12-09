import { cleanup, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ThreadMarkdown } from '../../src/components/Threads/ThreadMarkdown'
import { changeLanguage } from '../../src/i18n'

// Lane Q (OXE 1.6.3, frames f024/f046 of "OxeChat feio"): in a column that mixed numbers and text, "0" and "257" sat
// far right under a left header, and every column took 112 px or more. A column has one alignment now, its header
// included: the GFM delimiter row decides, else a column of numbers sits right; figures are tabular; the table is as
// wide as what it holds.

const TABLE = [
  '| Item | T3 Code | OXESpace |',
  '|---|---|---|',
  '| Stars | ~83.6k | 0 |',
  '| Contributors | more than 200 | 3 |',
  '| PRs merged | ~1964 | 257 |',
  '| Latest release | v0.1.13 | v1.6.2, on 26/11 |',
  '| Nightly builds | several a day | — |'
].join('\n')

const NUMBERS = ['| Endpoint | Calls | p95 ms |', '|---|---|---|', '| /refunds | 1204 | 81.5 |', '| /payments | 98 | — |'].join('\n')
const DECLARED = ['| Name | Note |', '|:---|---:|', '| a | text on the right |'].join('\n')

const column = (index: number): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(`tr > :nth-child(${index})`)]
const css = readFileSync(join(process.cwd(), 'src/components/Threads/ThreadMarkdown.css'), 'utf8')

beforeEach(async () => { await changeLanguage('en') })
afterEach(() => cleanup())

describe('Lane Q · Markdown tables', () => {
  it('a column that mixes numbers and text stays left as a whole, header included', () => {
    render(<ThreadMarkdown text={TABLE} />)
    for (const cell of column(3)) {
      expect(cell.getAttribute('data-align'), cell.textContent ?? '').toBeNull()
      expect(cell).not.toHaveAttribute('data-numeric')
    }
  })

  it('a column of numbers sits right, its header with it, and a dash does not make it text', () => {
    render(<ThreadMarkdown text={NUMBERS} />)
    for (const index of [2, 3]) for (const cell of column(index)) expect(cell.getAttribute('data-align'), cell.textContent ?? '').toBe('right')
    expect(column(2)[1]).toHaveAttribute('data-numeric', 'true')
    expect(column(3).find(cell => cell.textContent === '—')).not.toHaveAttribute('data-numeric')
    for (const cell of column(1)) expect(cell.getAttribute('data-align')).toBeNull()
  })

  it('the delimiter row decides, for the header too', () => {
    render(<ThreadMarkdown text={DECLARED} />)
    expect(column(1).map(cell => cell.getAttribute('data-align'))).toEqual(['left', 'left'])
    expect(column(2).map(cell => cell.getAttribute('data-align'))).toEqual(['right', 'right'])
  })

  it('[css] figures are tabular everywhere, the table fills its framed card, aligned cells follow their column', () => {
    expect(css).toMatch(/\.thread-markdown table \{[^}]*width:\s*(?:auto|100%)[^}]*font-variant-numeric:\s*tabular-nums/)
    expect(css).not.toMatch(/min-width:\s*112px/)
    expect(css).toMatch(/:is\(th,td\)\[data-align='right'\] \{ text-align: right; \}/)
    expect(css).toMatch(/:is\(th,td\)\[data-align='center'\] \{ text-align: center; \}/)
  })

  it('a cell that is one token (a date, a region, a locale) is never broken at its hyphens, and negative deltas stay numeric', () => {
    render(<ThreadMarkdown text={['| When | Region | Locale | Delta |', '|---|---|---|---:|', '| 2026-10-01T12:00:00Z | sa-east-1 | en-US | -451 |'].join('\n')} />)
    for (const text of ['2026-10-01T12:00:00Z', 'sa-east-1', 'en-US']) expect([...document.querySelectorAll('td')].find(cell => cell.textContent === text)).toHaveAttribute('data-token', 'true')
    expect([...document.querySelectorAll('td')].find(cell => cell.textContent === '-451')).toHaveAttribute('data-numeric', 'true')
    expect(css).toMatch(/:is\(th,td\)\[data-token='true'\] \{ white-space: nowrap; \}/)
  })
})
