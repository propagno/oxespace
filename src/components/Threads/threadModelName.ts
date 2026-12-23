import type { ThreadModelCatalog } from '../../../shared/types/thread'

/** The id Claude Code gives "whatever the account's default is": a choice, never a model's name (T57). */
const DEFAULT_ALIAS = 'default'

/**
 * A provider's model id as people say it: "claude-opus-5-5" is "Opus 5.5", "claude-3-5-sonnet-20241022" is
 * "Sonnet 3.5", "opus" is "Opus". Any other id is shown as it is.
 */
export function modelDisplayName(id: string): string {
  const bare = id.replace(/\[[^\]]*\]$/, '')
  const family = '(opus|sonnet|haiku|fable)'
  const version = (major: string, minor?: string) => minor && minor.length <= 2 ? `${major}.${minor}` : major
  const name = (value: string) => value[0].toUpperCase() + value.slice(1)
  let match = new RegExp(`^claude-${family}-(\\d+)(?:-(\\d+))?(?:-\\d{8})?$`, 'i').exec(bare)
  if (match) return `${name(match[1].toLowerCase())} ${version(match[2], match[3])}`
  match = new RegExp(`^claude-(\\d+)(?:-(\\d+))?-${family}(?:-\\d{8})?$`, 'i').exec(bare)
  if (match) return `${name(match[3].toLowerCase())} ${version(match[1], match[2])}`
  if (new RegExp(`^${family}$`, 'i').test(bare)) return name(bare.toLowerCase())
  return id
}

/**
 * The model chip's name (T58 §4.1): the model the conversation runs, never "default". A model picked by name shows
 * its catalog label. Otherwise it is the provider's default when the catalog names a real model; when the default
 * is Claude's alias, or the provider doesn't say (`defaultKnown: false`), it is the model the session reported on
 * its last turn; failing that, the model the alias itself names in the catalog ("Default (recommended)" with
 * "Fable 5.2 · …" under it), unless settings may override the default. `null` means not known yet: the caller says
 * "Provider default".
 */
export function modelChipName({ chosen, catalog, reported }: { chosen?: string; catalog: ThreadModelCatalog; reported?: string }): string | null {
  const label = (id: string) => {
    const exact = catalog.models.find(model => model.id.toLowerCase() === id.toLowerCase())
    if (exact && exact.id !== DEFAULT_ALIAS) return exact.label
    const stripped = id.replace(/-(?:low|medium|high)$/i, '')
    if (stripped !== id) {
      const base = catalog.models.find(model => model.id.toLowerCase() === stripped.toLowerCase())
      if (base && base.id !== DEFAULT_ALIAS) return base.label
    }
    return modelDisplayName(id)
  }
  if (chosen && chosen !== DEFAULT_ALIAS) return label(chosen)
  const fallback = catalog.defaultKnown === false ? undefined : catalog.defaultModel
  if (fallback && fallback !== DEFAULT_ALIAS) return label(fallback)
  if (reported && reported !== DEFAULT_ALIAS) return label(reported)
  return catalog.defaultKnown === false ? null : aliasModelName(catalog)
}

/** The model Claude's "default" entry says it stands for, read from the words the picker already shows for it. */
function aliasModelName(catalog: ThreadModelCatalog): string | null {
  const alias = catalog.models.find(model => model.id === DEFAULT_ALIAS)
  const named = alias ? /\b(opus|sonnet|haiku|fable)\s+\d+(?:\.\d+)?/i.exec(`${alias.description} ${alias.label}`) : null
  return named ? named[0][0].toUpperCase() + named[0].slice(1) : null
}

/**
 * Compact display name for tight composer widths (<= 560px / narrow): strips redundant vendor prefixes
 * ("Claude Sonnet 4.6" -> "Sonnet 4.6", "Claude 3.5 Sonnet" -> "Sonnet 3.5", "OpenAI GPT-5" -> "GPT-5")
 * and trailing parenthetical qualifiers ("Sonnet 4.6 (1M context)" -> "Sonnet 4.6"), so the active model
 * stays readable instead of truncating to "Cl...". The caller keeps the full model name in the tooltip.
 */
export function compactModelLabel(label: string): string {
  const trimmed = label.trim()
  if (!trimmed) return trimmed
  const displayed = modelDisplayName(trimmed)
  const withoutParens = displayed.replace(/\s*\([^)]*\)\s*$/, '').trim() || displayed
  const claudeVersionFirst = /^(?:anthropic\s+)?claude\s+(\d+(?:\.\d+)?)\s+(opus|sonnet|haiku|fable)\b(.*)$/i.exec(withoutParens)
  if (claudeVersionFirst) {
    const family = claudeVersionFirst[2][0].toUpperCase() + claudeVersionFirst[2].slice(1).toLowerCase()
    const rest = claudeVersionFirst[3].trim()
    return rest ? `${family} ${claudeVersionFirst[1]} ${rest}` : `${family} ${claudeVersionFirst[1]}`
  }
  const withoutVendor = withoutParens.replace(/^(?:(?:anthropic\s+)?claude|openai|google)\s+(?=\S)/i, '').trim()
  return withoutVendor || withoutParens
}

/**
 * Resolves the active catalog item id for the model picker checkmark and effort lookup, even when `chosen`
 * is empty and the effective model comes from `catalog.defaultModel`, `reported` (`contextReport.model` /
 * `sessionModel`), an `isDefault` catalog item, or Claude's `default` entry.
 */
export function resolveActiveModelId({ chosen, catalog, reported }: {
  chosen?: string
  catalog: ThreadModelCatalog
  reported?: string
}): string | undefined {
  const matchCatalog = (candidate?: string): string | undefined => {
    const trimmed = candidate?.trim()
    if (!trimmed) return undefined
    const lower = trimmed.toLowerCase()
    const exact = catalog.models.find(model => model.id.toLowerCase() === lower)
    if (exact) return exact.id
    const stripped = trimmed.replace(/-(?:none|minimal|low|medium|high|xhigh|max)$/i, '')
    if (stripped !== trimmed) {
      const base = catalog.models.find(model => model.id.toLowerCase() === stripped.toLowerCase())
      if (base) return base.id
    }
    const targetDisplay = compactModelLabel(modelDisplayName(trimmed)).toLowerCase()
    const byDisplay = catalog.models.find(model => model.id !== DEFAULT_ALIAS && (
      compactModelLabel(modelDisplayName(model.id)).toLowerCase() === targetDisplay
      || compactModelLabel(model.label).toLowerCase() === targetDisplay
    ))
    if (byDisplay) return byDisplay.id
    const family = /\b(opus|sonnet|haiku|fable)\b/i.exec(trimmed.replace(/[-_]/g, ' '))?.[1]?.toLowerCase()
    if (family) {
      const byFamily = catalog.models.find(model => model.id.toLowerCase() === family)
      if (byFamily) return byFamily.id
    }
    return undefined
  }
  const fromChosen = matchCatalog(chosen)
  if (fromChosen) return fromChosen
  if (chosen && chosen !== DEFAULT_ALIAS) return chosen
  const fromDefault = catalog.defaultKnown === false ? undefined : matchCatalog(catalog.defaultModel)
  if (fromDefault && fromDefault !== DEFAULT_ALIAS) return fromDefault
  const fromReported = matchCatalog(reported)
  if (fromReported) return fromReported
  if (fromDefault) return fromDefault
  const flaggedDefault = catalog.models.find(model => model.isDefault)?.id
  if (flaggedDefault) return flaggedDefault
  if (!chosen && catalog.models.some(model => model.id === DEFAULT_ALIAS)) return DEFAULT_ALIAS
  return chosen || catalog.defaultModel
}
