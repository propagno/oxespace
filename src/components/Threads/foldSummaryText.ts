import type { FoldSummary } from '../../../shared/thread-tool-rows'
import { i18n } from '../../i18n'

type PartKey =
  | 'thread:fold.read'
  | 'thread:fold.edited'
  | 'thread:fold.ran'
  | 'thread:fold.queries'
  | 'thread:fold.http'
  | 'thread:fold.containers'

const PARTS: ReadonlyArray<{ field: keyof Pick<FoldSummary, 'read' | 'edited' | 'ran' | 'queries' | 'http' | 'containers'>; key: PartKey }> = [
  { field: 'read', key: 'thread:fold.read' },
  { field: 'edited', key: 'thread:fold.edited' },
  { field: 'ran', key: 'thread:fold.ran' },
  { field: 'queries', key: 'thread:fold.queries' },
  { field: 'http', key: 'thread:fold.http' },
  { field: 'containers', key: 'thread:fold.containers' }
]

export function foldSummaryText(summary: FoldSummary): string {
  const topParts = PARTS
    .map(entry => ({ count: Number(summary[entry.field] ?? 0), key: entry.key }))
    .filter(entry => entry.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
    .map(entry => i18n.t(entry.key, { count: entry.count }))

  const steps = Number(summary.steps ?? 0)
  const base = topParts.length > 0
    ? i18n.t('thread:fold.stepsWithParts', { count: steps, parts: topParts.join(', ') })
    : i18n.t('thread:fold.steps', { count: steps })

  const failed = Number(summary.failed ?? 0)
  const fixed = Number(summary.fixed ?? 0)
  if (failed > 0) {
    return `${base} · ${i18n.t('thread:fold.failed', { count: failed })}`
  }
  if (fixed > 0) {
    return `${base} · ${i18n.t('thread:fold.fixed', { count: fixed })}`
  }
  return base
}

/** A span under this is noise ("0.0 s"): the explore line leaves it out (OXE-532). */
const EXPLORE_SPAN_MIN_MS = 100

/**
 * The line of a run of reads and searches: "Explored 5 files and 2 searches · 1.8 s", "Read 1 file", "Ran 2 searches"
 * (OXE-532). No zero count, the plurals from the catalog (_one/_other, pt-BR _many), and the span from the first start
 * to the last end only from 0.1 s, with the language's decimal mark.
 */
export function exploreSummaryText({ files, searches, directories = 0, running = false, ms }: { files: number; searches: number; directories?: number; running?: boolean; ms: number }, language: string = i18n.language): string {
  if (running) return i18n.t('thread:explore.running')
  const filesText = i18n.t('thread:explore.files', { count: files })
  const searchesText = i18n.t('thread:explore.searches', { count: searches })
  const base = files > 0 && searches > 0 ? i18n.t('thread:explore.summaryBoth', { files: filesText, searches: searchesText })
    : searches > 0 ? i18n.t('thread:explore.summarySearches', { searches: searchesText })
      : files ? i18n.t('thread:explore.summaryFiles', { files: filesText }) : ''
  const head = directories ? [base, i18n.t('thread:explore.listed', { count: directories })].filter(Boolean).join(' · ') : base
  if (!(ms >= EXPLORE_SPAN_MIN_MS)) return head
  const seconds = (ms / 1000).toFixed(1)
  return `${head} · ${language.toLowerCase().startsWith('pt') ? seconds.replace('.', ',') : seconds} s`
}
