import { REDACTED, redactSecrets } from '../../../../shared/secrets'
import type { ThreadEvent } from '../../../../shared/types/thread'

// Evidence is an inert copy. Never rewrite a live approval, a command to dispatch or an undo patch.
const privateField = /^(?:authorization|proxy-authorization|cookie|set-cookie|x-api-key|password|passwd|api[_-]?key|(?:access|refresh|auth)[_-]?token|token|client[_-]?secret|secret|private[_-]?key)$/i

export function evidenceText(value: string): string {
  return redactSecrets(value.replace(/(^|\n)(\s*(?:cookie|set-cookie|proxy-authorization|authorization|x-api-key)\s*:\s*)[^\n]*/gi, `$1$2${REDACTED}`))
}

/** Retain the number of substitutions at persistence time. A replay must neither lose
 * that count nor mistake an existing literal marker in the original text for a secret. */
export function toolEvidence(event: Extract<ThreadEvent, { type: 'tool' }>) {
  let evidenceRedactions = event.evidenceRedactions ?? 0
  const mask = (value: string) => {
    const safe = evidenceText(value)
    if (safe !== value) evidenceRedactions += Math.max(0, safe.split(REDACTED).length - value.split(REDACTED).length)
    return safe
  }
  const detail = mask(event.detail ?? '')
  const output = event.output && mask(event.output)
  return { ...event, detail, output, ...(evidenceRedactions ? { evidenceRedactions } : {}) }
}

export function evidenceCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (key, item: unknown) => {
    if (privateField.test(key) && typeof item !== 'boolean') return REDACTED
    if (/^(?:env|environment|headers|answers|updatedInput)$/i.test(key) && typeof item === 'object') return undefined
    return typeof item === 'string' ? evidenceText(item) : item
  })) as T
}
