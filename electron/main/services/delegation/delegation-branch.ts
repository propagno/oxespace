import type { DelegationBranchIntent } from '../../../../shared/types/delegation'
import { mainMessage } from '../../../../shared/messages'
import { MainMessageError } from '../../ipc/main-message-error'

const DEFAULT_TEMPLATE = 'oxe/{slug}-{shortId}'
const DEFAULT_REFERENCE_TEMPLATE = 'oxe/{reference}-{slug}-{shortId}'
const PLACEHOLDERS = new Set(['reference', 'slug', 'shortId', 'date'])

export function branchSlug(value: string, max = 48): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.\/-]+|[.\/-]+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, max)
    .replace(/[.\/-]+$/g, '') || 'task'
}

export function validateExplicitBranchName(name: unknown): string {
  if (typeof name !== 'string' || !name.trim() || name.length > 240) {
    throw new MainMessageError(mainMessage('delegation.branchNameRequired', {}), 'BRANCH_NAME_REQUIRED')
  }
  const value = name
  const invalid = () => new MainMessageError(mainMessage('delegation.invalidBranchRef', { branch: value }), `INVALID_BRANCH_REF: ${value}`)
  if (value !== value.trim() || value.startsWith('-') || value === '@') throw invalid()
  if (/\s|[~^:?*\\\[\]]|\.\.|@\{|\/\/|^\/|\/$|^\.|\.$|\.lock(?:\/|$)/.test(value)) {
    throw invalid()
  }
  if (value.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.'))) throw invalid()
  return value
}

export function renderDelegationBranch(
  intent: DelegationBranchIntent | undefined,
  input: { objective: string; taskId: string; now?: Date }
): { intent: DelegationBranchIntent; branch: string } {
  const normalized: DelegationBranchIntent = intent ?? { strategy: 'generated' }
  if (typeof normalized !== 'object' || Array.isArray(normalized) || Object.keys(normalized).some(key => !['strategy', 'name', 'baseRef', 'remote', 'fetchBase', 'reuseExistingWorktree', 'reference', 'workLabel', 'template'].includes(key))) throw new Error('INVALID_BRANCH_INTENT')
  if (!['existing', 'create', 'generated'].includes(normalized.strategy)) throw new Error('INVALID_BRANCH_STRATEGY')
  for (const field of ['name', 'baseRef', 'remote', 'reference', 'workLabel', 'template'] as const) {
    const value = normalized[field]
    if (value !== undefined && (typeof value !== 'string' || value.length > 240 || value.includes('\0'))) throw new Error(`INVALID_BRANCH_${field.toUpperCase()}`)
  }
  for (const field of ['fetchBase', 'reuseExistingWorktree'] as const) {
    if (normalized[field] !== undefined && typeof normalized[field] !== 'boolean') throw new Error(`INVALID_BRANCH_${field.toUpperCase()}`)
  }
  if (normalized.strategy !== 'generated') {
    return { intent: normalized, branch: validateExplicitBranchName(normalized.name) }
  }

  const explicitTemplate = normalized.template?.trim()
  const reference = normalized.reference?.trim()
  const template = (!explicitTemplate || explicitTemplate === DEFAULT_TEMPLATE) && reference
    ? DEFAULT_REFERENCE_TEMPLATE
    : (explicitTemplate || DEFAULT_TEMPLATE)
  const unknown = [...template.matchAll(/\{([^{}]+)\}/g)].map(match => match[1]).filter(name => !PLACEHOLDERS.has(name))
  if (unknown.length) {
    throw new MainMessageError(mainMessage('delegation.unknownBranchPlaceholder', { placeholder: unknown[0] }), `UNKNOWN_BRANCH_PLACEHOLDER: ${unknown[0]}`)
  }
  const requiredReference = template.includes('{reference}')
  if (requiredReference && !reference) {
    throw new MainMessageError(mainMessage('delegation.branchReferenceRequired', {}), 'BRANCH_REFERENCE_REQUIRED')
  }
  const now = input.now ?? new Date()
  const values: Record<string, string> = {
    reference: reference ? branchSlug(reference, 64) : '',
    slug: branchSlug(normalized.workLabel?.trim() || input.objective),
    shortId: input.taskId.slice(0, 8).toLowerCase(),
    date: [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('')
  }
  const branch = template.replace(/\{([^{}]+)\}/g, (_match, name: string) => values[name] ?? '')
  return { intent: normalized, branch: validateExplicitBranchName(branch) }
}

export function checkoutDirectoryName(branch: string, taskId: string): string {
  const shortId = taskId.slice(0, 8).toLowerCase()
  const slug = branchSlug(branch.replaceAll('/', '-'), 72)
  if (slug === shortId || slug.endsWith(`-${shortId}`)) return slug
  return `${slug}-${shortId}`
}
