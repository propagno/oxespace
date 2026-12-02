import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ThreadProvider } from '../../../../shared/types/thread'

/** Settings files are small; anything bigger is not a settings file we should parse. */
const MAX_BYTES = 256 * 1024

export interface ModelOverrideEvidence {
  /** True when something other than the provider's catalog can pick the model. */
  mayOverride: boolean
  /** The concrete model id resolved from project/user settings or environment, when known. */
  overrideModel?: string
}

async function read(path: string): Promise<string | null> {
  try {
    const text = await readFile(path, 'utf8')
    return text.length <= MAX_BYTES ? text : null
  } catch { return null }
}

/** Reads the model id configured by a Claude settings file (`model` or `env.ANTHROPIC_MODEL`). */
export function claudeSettingsModel(text: string): string | undefined {
  try {
    const value = JSON.parse(text) as { model?: unknown; env?: { ANTHROPIC_MODEL?: unknown } }
    if (typeof value.model === 'string' && value.model.trim() !== '') return value.model.trim()
    if (typeof value.env?.ANTHROPIC_MODEL === 'string' && value.env.ANTHROPIC_MODEL.trim() !== '') return value.env.ANTHROPIC_MODEL.trim()
    return undefined
  } catch { return undefined }
}

/** A Claude settings file picks a model through `model` or through `env.ANTHROPIC_MODEL`. */
export function claudeSettingsPickModel(text: string): boolean {
  return claudeSettingsModel(text) !== undefined
}

/** Reads a top-level Codex `model = "..."` key: a `model` inside `[profiles.x]` is not the default. */
export function codexConfigModel(text: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.startsWith('[')) return undefined
    const match = /^model\s*=\s*["']([^"']+)["']/.exec(trimmed)
    if (match?.[1]?.trim()) return match[1].trim()
  }
  return undefined
}

/** Only top-level keys count: a `model` inside `[profiles.x]` is not the default. */
export function codexConfigPicksModel(text: string): boolean {
  return codexConfigModel(text) !== undefined
}

/**
 * Checks project/user settings and environment for an explicit model override.
 * Returns the resolved `overrideModel` alongside `mayOverride` so the picker can show the real active default.
 */
export async function detectModelOverride(provider: ThreadProvider, rootPath: string, env: NodeJS.ProcessEnv = process.env): Promise<ModelOverrideEvidence> {
  if (provider === 'claude') {
    const envModel = env.ANTHROPIC_MODEL?.trim() || undefined
    const home = env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude')
    const [localText, projectText, userText] = await Promise.all([
      read(join(rootPath, '.claude', 'settings.local.json')),
      read(join(rootPath, '.claude', 'settings.json')),
      read(join(home, 'settings.json'))
    ])
    const overrideModel = envModel
      ?? (localText !== null ? claudeSettingsModel(localText) : undefined)
      ?? (projectText !== null ? claudeSettingsModel(projectText) : undefined)
      ?? (userText !== null ? claudeSettingsModel(userText) : undefined)
    return overrideModel ? { mayOverride: true, overrideModel } : { mayOverride: false }
  }
  if (provider === 'antigravity') {
    // Antigravity resolves its catalog default directly in ThreadModelService.
    return { mayOverride: false }
  }
  const home = env.CODEX_HOME?.trim() || join(homedir(), '.codex')
  const [projectText, userText] = await Promise.all([
    read(join(rootPath, '.codex', 'config.toml')),
    read(join(home, 'config.toml'))
  ])
  const overrideModel = (projectText !== null ? codexConfigModel(projectText) : undefined)
    ?? (userText !== null ? codexConfigModel(userText) : undefined)
  return overrideModel ? { mayOverride: true, overrideModel } : { mayOverride: false }
}
