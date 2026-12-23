import { SECRET_PATTERNS } from '../../../../shared/secrets'

/**
 * OXE-518 · Where, at the end of terminal output, a secret may still be being printed: the phone's stream releases
 * everything before that point at once and holds only the rest (up to the hold timeout) until the next batch says
 * whether it was a secret. It asks the redactor's own patterns (shared/secrets.ts): a tail is a possible secret start
 * when one of them, matching from inside the tail, would run on into some continuation of it. A tail that is only
 * the first letters of a secret's fixed head (`gh`, `sk-a`, `passw`, `Bear`) is held too.
 */

/** Every pattern, global, so all matches of a tail are seen. */
const PATTERNS = SECRET_PATTERNS.map(pattern => new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`))
/** The patterns of a fixed length ending on a word boundary (AWS, Google, npm): their continuations must end exactly. */
const FIXED = PATTERNS.filter(pattern => /\}\\b/.test(pattern.source))

const A = (count: number): string => 'A'.repeat(count)
/** What could follow: a token's body, a value after `=` or `:`, a quoted value, a JWT's parts, a scheme's `://user:pass@host`. */
const CONTINUATIONS = [
  A(80), ` ${A(80)}`, `=${A(40)}`, `: ${A(40)}`, `"${A(40)}"`, `: "${A(40)}"`, `= ${A(40)}`,
  `.${A(16)}.${A(16)}`, `${A(16)}.eyJ${A(16)}.${A(16)}`, `.eyJ${A(16)}.${A(16)}`, `eyJ${A(16)}.${A(16)}`,
  '://A:A@h', '//A:A@h', '/A:A@h', ':A@h', 'A@h', ':AAAA@h'
]
const FIXED_CONTINUATIONS = Array.from({ length: 40 }, (_, index) => `${A(index + 1)} `)

/** The fixed heads of the patterns, for a tail cut inside one (`…gh`, `…sk-a`, `…passw`, `…ey` of a JWT's second part). */
const HEADS = [
  '-----BEGIN ', 'sk-ant-', 'sk_live_', 'sk_test_', 'rk_live_', 'rk_test_', 'pk_live_', 'pk_test_',
  'ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_', 'github_pat_', 'glpat-', 'xoxa-', 'xoxb-', 'xoxp-', 'xoxo-', 'xoxs-', 'xoxr-',
  'AIza', 'AKIA', 'ASIA', 'npm_', 'lin_api_', 'lin_oauth_', 'eyJ', 'Bearer ', 'Basic ',
  'password', 'passwd', 'client_secret', 'client-secret', 'clientsecret', 'api_key', 'api-key', 'apikey', 'access_token',
  'access-token', 'accesstoken', 'refresh_token', 'refresh-token', 'refreshtoken', 'auth_token', 'auth-token', 'authtoken',
  'authorization', 'secret', 'token', 'pwd'
]
/** At most this much of the end of the output is searched (a key block is found by its BEGIN line instead). */
const SEARCHED = 4096
const PRIVATE_KEY_HEADER = /^ [A-Z ]*PRIVATE KEY-----/
const PRIVATE_KEY_END = /-----END [A-Z ]*PRIVATE KEY-----/

const wordStart = (text: string, at: number): boolean => at === 0 || !/[A-Za-z0-9_]/.test(text[at - 1])

/**
 * The first index from which `text` may be the start of a secret still being printed, or `text.length` when none
 * can be. Only the last two lines are searched (no pattern but a private key spans more), at most SEARCHED characters.
 */
export function possibleSecretStart(text: string): number {
  // A key block: from its BEGIN line while that line is still open, or while a private key's block has no END yet.
  const begin = text.lastIndexOf('-----BEGIN')
  if (begin >= 0) {
    const rest = text.slice(begin + 10)
    if (!rest.includes('-----') || (PRIVATE_KEY_HEADER.test(rest) && !PRIVATE_KEY_END.test(rest))) return begin
  }
  const lastBreak = text.lastIndexOf('\n', text.length - 2)
  const previousBreak = lastBreak > 0 ? text.lastIndexOf('\n', lastBreak - 1) : -1
  const from = Math.max(previousBreak + 1, text.length - SEARCHED)
  const tail = text.slice(from)
  const lower = tail.toLowerCase()
  // A tail cut inside a head: that head's rest goes before each continuation, and the head's start is held.
  let earliest = tail.length
  const completions = ['']
  for (const head of HEADS) {
    const wanted = head.toLowerCase()
    for (let size = Math.min(head.length - 1, tail.length); size >= 1; size--) {
      if (lower.endsWith(wanted.slice(0, size)) && wordStart(tail, tail.length - size)) {
        completions.push(head.slice(size))
        earliest = Math.min(earliest, tail.length - size)
        break
      }
    }
  }
  const scan = (patterns: RegExp[], continuations: string[]): void => {
    for (const completion of completions) {
      for (const continuation of continuations) {
        const probe = tail + completion + continuation
        for (const pattern of patterns) {
          for (const match of probe.matchAll(pattern)) {
            const at = match.index ?? 0
            if (at >= earliest) break
            if (at + match[0].length > tail.length) { earliest = at; break }
          }
        }
      }
    }
  }
  scan(PATTERNS, CONTINUATIONS)
  scan(FIXED, FIXED_CONTINUATIONS)
  return from + earliest
}
