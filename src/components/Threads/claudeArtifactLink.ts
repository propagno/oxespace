import { parseExternalUrl } from '../../lib/externalLinks'

/** Check the raw path before URL normalization can collapse dot segments. */
export function claudeArtifactLink(href: string) {
  const path = /^https:\/\/claude\.ai(?::443)?(\/[^?#]*)/i.exec(href)?.[1]
  const match = path && /^\/(code\/artifact|public\/artifacts|artifacts?)\/([\w-]+)\/?$/.exec(path)
  if (!match || /[\s\u0000-\u001f\u007f]/.test(href)) return null
  const url = parseExternalUrl(href)
  if (url?.origin !== 'https://claude.ai') return null
  const version = url.searchParams.get('version') || url.searchParams.get('v')
  return {
    url: href, id: match[2], publicLink: match[1] === 'public/artifacts',
    version: version && /^[\w.-]{1,64}$/.test(version) ? version : null
  }
}

export function claudeArtifactUrl(href: string): string | null {
  return claudeArtifactLink(href)?.url ?? null
}
