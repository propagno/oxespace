import { commandCategoryLabel } from '../src/commands/commandText'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KEYBINDINGS, SCOPE_LABELS, VIEW_NAMES } from '../src/keyboard/keybindings'
import { bindingLabel } from '../src/keyboard/labels'

const ROOT = join(__dirname, '..')
const LOCALES = join(ROOT, 'shared', 'locales')
const LANGUAGES = ['en', 'pt-BR'] as const

/** "Thread" as the mode, or as a name for a conversation, in any case. */
const THREAD = /\bthreads?\b/i
const LEGACY = /\bOxe(?:Code|Chat|Query)\b/

/** Values that keep one of the old words on purpose. */
const ALLOWED: Array<{ language: string; file: string; key: string; why: string }> = [
  { language: 'en', file: 'thread.json', key: 'dialogs.branchPlaceholder', why: 'the thread/<date> branch name the main process generates (thread-worktree.ts), shown verbatim' },
  { language: 'pt-BR', file: 'thread.json', key: 'dialogs.branchPlaceholder', why: 'the thread/<data> branch name the main process generates (thread-worktree.ts), shown verbatim' },
  { language: 'en', file: 'settings.json', key: 'tools.sourceHint.project', why: 'the oxe.yaml key thread.tools, shown verbatim so the person can find it in the file' },
  { language: 'pt-BR', file: 'settings.json', key: 'tools.sourceHint.project', why: 'a chave thread.tools do oxe.yaml, mostrada como está para a pessoa achá-la no arquivo' }
]

function flatten(value: unknown, prefix = ''): Array<[string, string]> {
  if (value && typeof value === 'object') return Object.entries(value as Record<string, unknown>).flatMap(([key, inner]) => flatten(inner, prefix ? `${prefix}.${key}` : key))
  return [[prefix, String(value)]]
}

function catalogs(): Array<{ language: string; file: string; key: string; text: string }> {
  return LANGUAGES.flatMap(language => readdirSync(join(LOCALES, language))
    .filter(file => file.endsWith('.json') && file !== 'main.json')
    .flatMap(file => flatten(JSON.parse(readFileSync(join(LOCALES, language, file), 'utf8')))
      .map(([key, text]) => ({ language, file, key, text }))))
}

const allowed = (entry: { language: string; file: string; key: string }): boolean =>
  ALLOWED.some(item => item.language === entry.language && item.file === entry.file && item.key === entry.key)

describe('mode names in the interface copy', () => {
  it('keeps legacy product names and internal thread terminology out of visible text', () => {
    const found = catalogs().filter(entry => !allowed(entry) && !entry.key.startsWith('commands.formerly.') && (THREAD.test(entry.text) || LEGACY.test(entry.text)))
      .map(entry => `${entry.language}/${entry.file} ${entry.key}: ${entry.text.slice(0, 100)}`)
    expect(found).toEqual([])
  })

  it('keeps every allowlisted value present, so the allowlist cannot go stale', () => {
    const entries = catalogs()
    for (const item of ALLOWED) expect(entries.some(entry => allowed(entry) && entry.language === item.language && entry.key === item.key), `${item.language}/${item.file} ${item.key}`).toBe(true)
  })

  it('names the modes Code, Chat and Query in their titles, in both languages', () => {
    for (const language of LANGUAGES) {
      const common = JSON.parse(readFileSync(join(LOCALES, language, 'common.json'), 'utf8')) as { nav: { modeTitle: Record<string, string> } }
      expect(common.nav.modeTitle.code, language).toMatch(/^Code: /)
      expect(common.nav.modeTitle.thread, language).toMatch(/^Chat: /)
      expect(common.nav.modeTitle.data, language).toMatch(/^Query: /)
    }
  })

  it('uses the same names in the mode switch, the View menu, the shortcut guide and the shortcut settings', () => {
    for (const file of ['src/components/Navigation/ModeSwitch.tsx', 'src/components/Navigation/appMenus.ts', 'src/components/Keyboard/ShortcutGuide.tsx']) {
      const source = readFileSync(join(ROOT, file), 'utf8')
      expect(source, file).toContain('VIEW_NAMES')
      expect(source, file).not.toMatch(/'Oxe(?:Code|Chat|Query)'/)
    }
    expect(VIEW_NAMES).toEqual({ code: 'Code', thread: 'Chat', data: 'Query', agent: 'Agent' })
    expect(SCOPE_LABELS.code).toBe('Code')
    expect(SCOPE_LABELS.thread).toBe('Chat')
    expect(SCOPE_LABELS.oxequery).toBe('Query')
    const labels = KEYBINDINGS.map(binding => bindingLabel(binding)).filter(label => THREAD.test(label) || LEGACY.test(label))
    expect(labels).toEqual([])
  })

  it('names them the same way in the command palette', () => {
    expect(commandCategoryLabel('OxeChat')).toBe('Chat')
    expect(commandCategoryLabel('OxeQuery')).toBe('Query')
  })
})
