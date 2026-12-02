import { describe, expect, it } from 'vitest'
import { modelChipName, modelDisplayName } from '../../src/components/Threads/threadModelName'

const claude = { models: [
  { id: 'default', label: 'Default (recommended)', description: '', efforts: [], isDefault: true },
  { id: 'sonnet', label: 'Sonnet', description: '', efforts: [] }
], defaultModel: 'default' }

describe('modelDisplayName', () => {
  it('names provider ids as people say them', () => {
    expect(modelDisplayName('claude-opus-5-5')).toBe('Opus 5.5')
    expect(modelDisplayName('claude-sonnet-4-5-20250929')).toBe('Sonnet 4.5')
    expect(modelDisplayName('claude-opus-4-20250514')).toBe('Opus 4')
    expect(modelDisplayName('claude-3-5-haiku-20241022')).toBe('Haiku 3.5')
    expect(modelDisplayName('claude-opus-5-5[1m]')).toBe('Opus 5.5')
    expect(modelDisplayName('opus')).toBe('Opus')
    expect(modelDisplayName('gpt-5.1-codex')).toBe('gpt-5.1-codex')
  })
})

/** T57: the picker said "default" instead of the model the conversation runs. */
describe('modelChipName', () => {
  it('never says "default": Claude\'s alias shows the model the session reported', () => {
    expect(modelChipName({ chosen: 'default', catalog: claude, reported: 'claude-opus-5-5' })).toBe('Opus 5.5')
    expect(modelChipName({ catalog: claude, reported: 'claude-opus-5-5' })).toBe('Opus 5.5')
  })

  it('is unknown before the first turn when the default is only an alias', () => {
    expect(modelChipName({ chosen: 'default', catalog: claude })).toBeNull()
  })

  it('names the model the alias stands for when the catalog says it, before any turn reported one', () => {
    const named = { ...claude, models: [{ ...claude.models[0], description: 'Fable 5.2 · Best for everyday work' }, claude.models[1]] }
    expect(modelChipName({ chosen: 'default', catalog: named })).toBe('Fable 5.2')
    expect(modelChipName({ catalog: named })).toBe('Fable 5.2')
    // What the session really ran wins over what the catalog promised.
    expect(modelChipName({ catalog: named, reported: 'claude-opus-5-5' })).toBe('Opus 5.5')
    // Settings may pick another model: the catalog's promise is not shown then.
    expect(modelChipName({ catalog: { ...named, defaultKnown: false } })).toBeNull()
  })

  it('shows a picked model by its catalog label', () => {
    expect(modelChipName({ chosen: 'sonnet', catalog: claude, reported: 'claude-opus-5-5' })).toBe('Sonnet')
  })

  it('names a real default from the catalog, and trusts only the report when settings may override it', () => {
    const codex = { models: [{ id: 'gpt-5.1-codex', label: 'GPT-5.1 Codex', description: '', efforts: [], isDefault: true }], defaultModel: 'gpt-5.1-codex' }
    expect(modelChipName({ catalog: codex })).toBe('GPT-5.1 Codex')
    expect(modelChipName({ catalog: { ...codex, defaultModel: undefined, defaultKnown: false } })).toBeNull()
    expect(modelChipName({ catalog: { ...codex, defaultModel: undefined, defaultKnown: false }, reported: 'gpt-5.1-codex' })).toBe('GPT-5.1 Codex')
  })

  it('resolves human-friendly labels for settings-overridden and Antigravity default models', () => {
    const agy = {
      models: [{ id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', description: '', efforts: ['low', 'medium', 'high'], isDefault: true }],
      defaultModel: 'gemini-4-carbon',
      defaultKnown: true
    }
    expect(modelChipName({ catalog: agy })).toBe('Gemini 4 Carbon')
    expect(modelChipName({ catalog: agy, reported: 'gemini-4-carbon-medium' })).toBe('Gemini 4 Carbon')
    expect(modelChipName({ catalog: { ...claude, defaultModel: 'claude-opus-5-5', defaultKnown: true } })).toBe('Opus 5.5')
  })
})
