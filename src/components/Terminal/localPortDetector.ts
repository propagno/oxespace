import { stripTerminalControl } from '../../utils/paneDisplay'

// Matches local dev-server URLs with an explicit port (80..65535) on localhost, 127.0.0.1, or [::1].
const LOCAL_SERVER_URL_RE = /(?<![\w.@/-])https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})(?:\/[^\s"'`<>)\]}]*)?/gi

const TRAILING_PUNCT_RE = /[.,;:!?]+$/
const VALID_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

function validateLocalServerUrl(raw: string, matchedPort: string): string | null {
  const cleaned = raw.replace(TRAILING_PUNCT_RE, '')
  if (!cleaned || cleaned.length > 2048) return null
  if (!/^\d{2,5}$/.test(matchedPort)) return null
  const port = Number(matchedPort)
  if (!Number.isInteger(port) || port < 80 || port > 65535 || String(port) !== matchedPort) return null

  let parsed: URL
  try {
    parsed = new URL(cleaned)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (!VALID_HOSTS.has(parsed.hostname.toLowerCase())) return null

  // Normalize bare root trailing slash (e.g. http://localhost:5173/ -> http://localhost:5173)
  if (parsed.pathname === '/' && !parsed.search && !parsed.hash && cleaned.endsWith('/')) {
    return cleaned.slice(0, -1)
  }
  return cleaned
}

/**
 * Extracts a local dev-server URL (`http(s)://localhost|127.0.0.1|[::1]:PORT`, port 80..65535)
 * from a PTY output chunk, stripping ANSI/control sequences and ignoring non-local or malformed hosts.
 * When multiple valid local URLs appear in one chunk, returns the latest one.
 */
export function detectLocalServerUrl(chunk: string): string | null {
  if (!chunk) return null
  const plain = stripTerminalControl(chunk)
  if (!plain.includes('://')) return null

  let found: string | null = null
  LOCAL_SERVER_URL_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = LOCAL_SERVER_URL_RE.exec(plain)) !== null) {
    const valid = validateLocalServerUrl(match[0], match[1])
    if (valid) found = valid
  }
  return found
}

/** Formats a detected local server URL into a compact port chip label (e.g. `:4331`). */
export function formatPortChip(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.port) return `:${parsed.port}`
    if (parsed.protocol === 'https:') return ':443'
    if (parsed.protocol === 'http:') return ':80'
  } catch {
    const fallback = /:(\d{2,5})(?:\/|$)/.exec(url)
    if (fallback) return `:${fallback[1]}`
  }
  return ''
}
