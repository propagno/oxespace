export const MAX_SAVED_SITES = 8

/** Only this canonical value may cross IPC or be written to the site list. */
export function siteOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.origin.length > 300) return null
  return url.origin
}

export function isSiteOrigin(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 300 && siteOrigin(value) === value
}
