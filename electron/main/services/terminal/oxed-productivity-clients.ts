import { bm25SearchNative, fuzzyRankNative } from './oxed-mcp-patch-clients'
import { evaluateApprovalPolicyNative } from './oxed-wave2-clients'
import { chunkSourceFileNative, mergeThreeWayNative } from './oxed-wave3-clients'
import type { PtyDaemonBm25SearchResult, PtyDaemonFuzzyRankResult } from './oxed-mcp-patch-types'
import type { PtyDaemonPolicyDecisionResult } from './oxed-wave2-types'
import type {
  PtyDaemonChunkSourceFileResult,
  PtyDaemonMergeThreeWayResult,
  PtyDaemonSourceChunk
} from './oxed-wave3-types'

export { bm25SearchNative, chunkSourceFileNative, evaluateApprovalPolicyNative, fuzzyRankNative, mergeThreeWayNative }
export type {
  PtyDaemonBm25SearchResult, PtyDaemonChunkSourceFileResult, PtyDaemonFuzzyRankResult,
  PtyDaemonMergeThreeWayResult, PtyDaemonPolicyDecisionResult, PtyDaemonSourceChunk
}

function inferLanguageFromPath(path: string): string {
  const dot = path.lastIndexOf('.')
  if (dot < 0 || dot === path.length - 1) return 'text'
  return path.slice(dot + 1).toLowerCase()
}

export async function rankCandidatesWithNative(
  query: string,
  candidates: string[],
  limit?: number
): Promise<PtyDaemonFuzzyRankResult> {
  if (candidates.length === 0) return { matches: [] }
  const native = await fuzzyRankNative(query, candidates, limit)
  if (native && Array.isArray(native.matches)) return native

  const cap = limit && limit > 0 ? limit : candidates.length
  const needle = query.trim().toLowerCase()
  if (!needle) {
    return {
      matches: candidates.slice(0, cap).map((text, index) => ({ index, text, score: 0, positions: [] }))
    }
  }

  const matches: PtyDaemonFuzzyRankResult['matches'] = []
  for (let index = 0; index < candidates.length; index++) {
    const text = candidates[index]
    const pos = text.toLowerCase().indexOf(needle)
    if (pos < 0) continue
    const positions = Array.from({ length: needle.length }, (_, offset) => pos + offset)
    const score = pos === 0 ? 1_000 - text.length : 500 - pos
    matches.push({ index, text, score, positions })
  }
  matches.sort((a, b) => b.score - a.score || a.index - b.index)
  return { matches: matches.slice(0, cap) }
}

export async function searchDocumentsBm25WithNative(
  query: string,
  documents: Array<{ id: string; text: string }>,
  limit?: number
): Promise<PtyDaemonBm25SearchResult> {
  if (documents.length === 0) return { hits: [] }
  const native = await bm25SearchNative(query, documents, limit)
  if (native && Array.isArray(native.hits)) return native

  const terms = [...new Set(query.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean))]
  if (terms.length === 0) return { hits: [] }

  const cap = limit && limit > 0 ? limit : documents.length
  const hits: PtyDaemonBm25SearchResult['hits'] = []
  for (const doc of documents) {
    const lower = doc.text.toLowerCase()
    const matchedTerms = terms.filter(term => lower.includes(term))
    if (matchedTerms.length === 0) continue
    hits.push({ id: doc.id, score: matchedTerms.length / terms.length, matchedTerms })
  }
  hits.sort((a, b) => b.score - a.score)
  return { hits: hits.slice(0, cap) }
}

export async function chunkSourceWithNative(
  path: string,
  content: string,
  maxChunkTokens?: number
): Promise<PtyDaemonChunkSourceFileResult> {
  const native = await chunkSourceFileNative(path, content, maxChunkTokens)
  if (native?.ok && Array.isArray(native.chunks)) return native
  if (!content) return { ok: true, chunks: [] }

  const maxChars = Math.max(256, (maxChunkTokens && maxChunkTokens > 0 ? maxChunkTokens : 512) * 4)
  const language = inferLanguageFromPath(path)
  const lines = content.split(/\r?\n/)
  const chunks: PtyDaemonSourceChunk[] = []
  let startIdx = 0

  while (startIdx < lines.length) {
    let endIdx = startIdx
    let charCount = lines[startIdx].length
    while (endIdx + 1 < lines.length && charCount + lines[endIdx + 1].length + 1 <= maxChars) {
      endIdx++
      charCount += lines[endIdx].length + 1
    }
    chunks.push({
      language,
      content: lines.slice(startIdx, endIdx + 1).join('\n'),
      startLine: startIdx + 1,
      endLine: endIdx + 1
    })
    startIdx = endIdx + 1
  }
  return { ok: true, chunks }
}

export async function mergeThreeWayWithNative(
  base: string,
  ours: string,
  theirs: string,
  strategy?: 'markers' | 'ours' | 'theirs' | 'union'
): Promise<PtyDaemonMergeThreeWayResult> {
  const native = await mergeThreeWayNative(base, ours, theirs, strategy)
  if (native?.ok) return native

  if (ours === theirs || theirs === base) return { ok: true, merged: ours, hasConflicts: false, conflictCount: 0 }
  if (ours === base) return { ok: true, merged: theirs, hasConflicts: false, conflictCount: 0 }
  if (strategy === 'ours') return { ok: true, merged: ours, hasConflicts: false, conflictCount: 0 }
  if (strategy === 'theirs') return { ok: true, merged: theirs, hasConflicts: false, conflictCount: 0 }
  if (strategy === 'union') return { ok: true, merged: `${ours}\n${theirs}`, hasConflicts: false, conflictCount: 0 }
  return {
    ok: true,
    merged: `<<<<<<< ours\n${ours}\n=======\n${theirs}\n>>>>>>> theirs`,
    hasConflicts: true,
    conflictCount: 1
  }
}

export async function evaluatePolicyWithNative(
  policy: Record<string, unknown>,
  request: Record<string, unknown>
): Promise<PtyDaemonPolicyDecisionResult> {
  const native = await evaluateApprovalPolicyNative(policy, request)
  if (native?.ok) return native
  return { ok: true, decision: 'ask', reason: 'native-policy-unavailable' }
}
