import { parseMarkdownHast, type ThreadHastRoot } from './threadMarkdownParse'

/**
 * OXE-549 · The render worker's parse, with KaTeX loaded only by the first answer that may hold a formula. KaTeX is
 * most of the worker's module (~260 of 423 kB) and its tables live in the worker's heap for as long as the worker
 * runs; a conversation without math never loads it. The same tree as `parseThreadMarkdown` (threadRenderCore.ts):
 * the main thread's and the tests' path keep that one.
 */
type Katex = typeof import('katex').default
let katex: Katex | null = null
let loading: Promise<Katex> | null = null

/** True when `text` may hold TeX the parser renders (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`, a fenced `math` block). */
export function mayHoldMath(text: string): boolean {
  return text.includes('$') || text.includes('\(') || text.includes('\[') || /(^|\n) {0,3}(`{3,}|~{3,})\s*math\b/.test(text)
}

function renderKatexHtml(tex: string, display: boolean): string | null {
  if (!katex) return null
  try {
    return katex.renderToString(tex, { displayMode: display, throwOnError: true, strict: 'ignore', trust: false, output: 'htmlAndMathml', maxExpand: 1000, maxSize: 40 })
  } catch {
    return null
  }
}

/** Parses `text`; loads KaTeX first when the text may hold math and it has not loaded yet. */
export async function parseThreadMarkdownLazyMath(text: string, load: () => Promise<Katex> = async () => (await import('katex')).default): Promise<ThreadHastRoot> {
  if (!katex && mayHoldMath(text)) {
    loading ??= load().then(module => (katex = module))
    try { await loading } catch { loading = null }
  }
  return parseMarkdownHast(text, renderKatexHtml)
}

/** Whether KaTeX has been loaded into this worker (for tests and diagnostics). */
export function katexLoaded(): boolean {
  return katex !== null
}

/** Forgets the loaded KaTeX (unit tests only). */
export function resetLazyMathForTest(): void {
  katex = null
  loading = null
}
