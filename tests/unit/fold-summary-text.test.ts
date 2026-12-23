import { afterEach, describe, expect, it } from 'vitest'
import { exploreSummaryText } from '../../src/components/Threads/foldSummaryText'
import { changeLanguage } from '../../src/i18n'

// OXE-532 CA-3: the line of a run of reads and searches has no zero count, the right plural in English and pt-BR, and
// no span under 0.1 s (it read "Explored 1 files and 0 searches · 0.0 s" on every conversation).
afterEach(async () => { await changeLanguage('en') })

describe('OXE-532 · the explore line', () => {
  it('explore summary omits zero counts and pluralizes', async () => {
    await changeLanguage('en')
    expect(exploreSummaryText({ files: 1, searches: 0, ms: 40 }, 'en')).toBe('Read 1 file')
    expect(exploreSummaryText({ files: 3, searches: 0, ms: 0 }, 'en')).toBe('Read 3 files')
    expect(exploreSummaryText({ files: 0, searches: 1, ms: 300 }, 'en')).toBe('Ran 1 search · 0.3 s')
    expect(exploreSummaryText({ files: 1, searches: 1, ms: 99 }, 'en')).toBe('Explored 1 file and 1 search')
    expect(exploreSummaryText({ files: 5, searches: 2, ms: 1_800 }, 'en')).toBe('Explored 5 files and 2 searches · 1.8 s')
    await changeLanguage('pt-BR')
    expect(exploreSummaryText({ files: 1, searches: 0, ms: 40 }, 'pt-BR')).toBe('Leu 1 arquivo')
    expect(exploreSummaryText({ files: 3, searches: 0, ms: 0 }, 'pt-BR')).toBe('Leu 3 arquivos')
    expect(exploreSummaryText({ files: 0, searches: 1, ms: 300 }, 'pt-BR')).toBe('Fez 1 busca · 0,3 s')
    expect(exploreSummaryText({ files: 1, searches: 2, ms: 50 }, 'pt-BR')).toBe('Explorou 1 arquivo e 2 buscas')
    expect(exploreSummaryText({ files: 5, searches: 2, ms: 1_800 }, 'pt-BR')).toBe('Explorou 5 arquivos e 2 buscas · 1,8 s')
  })

  it('never writes a zero, a "0.0 s" or a plural of one', async () => {
    for (const language of ['en', 'pt-BR'] as const) {
      await changeLanguage(language)
      for (const files of [0, 1, 2]) for (const searches of [0, 1, 2]) {
        if (!files && !searches) continue
        const text = exploreSummaryText({ files, searches, ms: 30 }, language)
        expect(text).not.toMatch(/\b0\b|0[.,]0/)
        expect(text).not.toMatch(/\b1 (files|searches|arquivos|buscas)\b/)
      }
    }
  })
})
