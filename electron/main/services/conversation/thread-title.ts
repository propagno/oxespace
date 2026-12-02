/**
 * The title a conversation gets from its first message. The text may start with markup the
 * app or an agent wrapped around it (`<artifact-content-author>…</artifact-content-author>`),
 * which made the sidebar show a raw tag; the title is the first thing a person would read.
 */
/**
 * A sentence that says how to answer, or only greets, is not what the conversation is about: "Do not use any tool.",
 * "Don't edit files.", "Sem usar ferramentas.", "Hi!". The title is the first sentence after those, when there is one.
 */
const NOT_THE_SUBJECT = /^(?:(?:please[, ]+)?(?:do not|don't|dont|never|without)\b|no (?:tools?|edits?|changes?|need)\b|(?:por favor[, ]+)?(?:não|nao|nunca|sem)(?=$|[\s,!.:])|(?:hi|hello|hey|oi|olá|ola|bom dia|boa tarde|boa noite|thanks|thank you|obrigad[oa])(?=$|[\s,!.:])[\s,!.:]*$)/i

/** Generic opening boilerplate stripped so the title leads with the actual subject. */
const BOILERPLATE_OPENERS: readonly RegExp[] = [
  /^(?:por\s+favor|pfv)[,:]?\s+/i,
  /^(?:eu\s+)?(?:quero|gostaria|preciso)\s+que\s+(?:voc[eê]|vc)\s+/i,
  /^(?:voc[eê]|vc)\s+(?:pode|poderia|consegue)\s+/i,
  /^(?:pode|poderia)\s+(?:por\s+favor\s+)?/i,
  /^(?:me\s+)?(?:ajude|ajuda)\s+a\s+/i,
  /^(?:crie|criar|fa[çc]a|fazer|implemente|implementar|adicione|adicionar)\s+(?:aqui\s+)?(?:neste|nesse|no)\s+(?:reposit[óo]rio|repo|projeto)\s+(?:(?:um|uma)\s+)?/i,
  /^(?:aqui\s+)?(?:neste|nesse)\s+(?:reposit[óo]rio|repo|projeto)[,:]?\s+/i,
  /^(?:i\s+)?(?:want|would\s+like|need)\s+you\s+to\s+/i,
  /^(?:please,\s+)?(?:can|could|would)\s+you\s+(?:please\s+)?/i,
  /^help\s+me\s+(?:to\s+)?/i,
  /^(?:create|build|add|write|implement)\s+in\s+this\s+(?:repository|repo|project)\s+(?:(?:a|an)\s+)?/i,
  /^in\s+this\s+(?:repository|repo|project)[,:]?\s+/i
]

function stripMarkdown(value: string): string {
  return value
    .replace(/^(?:\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+)+/, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=$|[\s.,!?:;)])/g, '$1$2')
    .replace(/(^|[\s(])_([^_\s][^_]*?)_(?=$|[\s.,!?:;)])/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripBoilerplate(value: string): string {
  let current = value
  let stripped = false
  for (let pass = 0; pass < 3; pass++) {
    let changed = false
    for (const pattern of BOILERPLATE_OPENERS) {
      const next = current.replace(pattern, '').trim()
      if (next !== current && next.length >= 3) {
        current = next
        stripped = true
        changed = true
      }
    }
    if (!changed) break
  }
  if (stripped && current.length > 0) {
    current = current.slice(0, 1).toUpperCase() + current.slice(1)
  }
  return current
}

export function deriveThreadTitle(text: string, limit = 56): string {
  const withoutBlocks = text.replace(/<([A-Za-z][\w:-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g, ' ')
  const source = withoutBlocks.trim() ? withoutBlocks : text
  const stripped = source.replace(/<\/?[A-Za-z][\w:-]*(?:\s[^>]*)?>/g, ' ')
  const lines = stripped
    .split(/\r?\n/)
    .map(entry => entry.replace(/\s+/g, ' ').trim())
    .filter(entry => Boolean(entry) && !/^```/.test(entry))
  const rawLine = lines.find(entry => !NOT_THE_SUBJECT.test(stripMarkdown(entry))) ?? lines[0] ?? ''
  const line = stripMarkdown(rawLine)
  const sentences = line.split(/(?<=[.!?])\s/).filter(Boolean)
  const rawSentence = sentences.find(entry => !NOT_THE_SUBJECT.test(entry)) ?? sentences[0] ?? line
  const sentence = stripBoilerplate(rawSentence)
  if (sentence.length <= limit) return sentence
  // A heading, not the whole prompt: cut at a word, and say that it was cut. A single long word is cut where it is.
  const head = sentence.slice(0, limit - 1)
  const space = head.lastIndexOf(' ')
  const body = sentence[limit - 1] === ' ' || space <= limit / 2 ? head : head.slice(0, space)
  return `${body.replace(/[\s,;:.\-–—]+$/, '')}…`
}

/**
 * The English placeholders unnamed conversations were stored with: 'New thread' before 1.4, 'New conversation' in 1.4
 * builds before the empty title. Main stores an empty title now and the window shows its own localized placeholder;
 * old rows read as empty, with no migration. Only the exact literals: a real title that merely contains one ("New
 * thread pool") is kept.
 */
export const LEGACY_UNNAMED_THREAD_TITLES: ReadonlySet<string> = new Set(['New thread', 'New conversation'])

/** A title as it leaves the database: the legacy placeholder reads as empty. */
export function readThreadTitle(title: string | null | undefined): string {
  return title && LEGACY_UNNAMED_THREAD_TITLES.has(title) ? '' : title ?? ''
}

/** True for a conversation nobody named yet, which its first message names. */
export function isUnnamedThreadTitle(title: string | null | undefined): boolean {
  return readThreadTitle(title) === ''
}

/** A conversation parsed from its row, with the legacy placeholder read as empty. */
export function parseThreadRow<T extends { title: string }>(json: string): T {
  const thread = JSON.parse(json) as T
  if (thread && typeof thread === 'object' && LEGACY_UNNAMED_THREAD_TITLES.has(thread.title)) thread.title = ''
  return thread
}
