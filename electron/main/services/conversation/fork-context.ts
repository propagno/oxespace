import type { ConversationThread, ThreadEvent } from '../../../../shared/types/thread'
import { redactSecrets } from '../../../../shared/secrets'
import { threadAgentName } from '../../../../shared/threadProviders'
import { maskLogLine } from '../oxequery/agent-output'
import { stripAnsi } from '../../utils/strip-ansi'

/** Maximum size of the one-shot continuation preamble for a transcript-forked conversation. */
export const FORK_CONTEXT_BRIEF_MAX_CHARS = 12_000

const MAX_RECENT_TURNS = 16
const MAX_TURN_CHARS = 1_200
const MAX_TOUCHED_FILES = 20

function sanitizeText(raw: string): string {
  const cleaned = redactSecrets(stripAnsi(raw).replace(/\r\n?/g, '\n'))
  return cleaned
    .split('\n')
    .map(maskLogLine)
    .join('\n')
    .trim()
}

function clipText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, Math.max(0, maxChars - 14)).trimEnd()}\n[truncated]`
}

function collectTouchedFiles(events: readonly ThreadEvent[]): string[] {
  const seen = new Set<string>()
  for (let index = events.length - 1; index >= 0 && seen.size < MAX_TOUCHED_FILES; index--) {
    const event = events[index]
    if (event.type === 'tool' && event.files?.length) {
      for (const file of event.files) {
        if (file.path && !seen.has(file.path)) seen.add(file.path)
        if (seen.size >= MAX_TOUCHED_FILES) break
      }
    } else if (event.type === 'turn-diff' && event.files.length) {
      for (const file of event.files) {
        if (file.path && !seen.has(file.path)) seen.add(file.path)
        if (seen.size >= MAX_TOUCHED_FILES) break
      }
    }
  }
  return [...seen].reverse()
}

interface TranscriptEntry {
  label: string
  body: string
}

function collectTranscriptEntries(events: readonly ThreadEvent[]): TranscriptEntry[] {
  const entries: TranscriptEntry[] = []
  for (const event of events) {
    if (event.type === 'message') {
      const clean = sanitizeText(event.text)
      if (!clean) continue
      entries.push({ label: event.role === 'user' ? 'User' : 'Assistant', body: clipText(clean, MAX_TURN_CHARS) })
    } else if (event.type === 'tool' && event.state === 'failed') {
      const detail = sanitizeText(event.output || event.detail || '')
      if (!detail) continue
      entries.push({ label: `Tool failed (${event.name})`, body: clipText(detail, 400) })
    } else if (event.type === 'completed' && event.status === 'failed' && event.error) {
      const clean = sanitizeText(event.error)
      if (clean) entries.push({ label: 'Turn failed', body: clipText(clean, 400) })
    }
  }
  return entries.slice(-MAX_RECENT_TURNS)
}

/**
 * Builds a concise, secret-redacted continuation brief for a forked conversation that does not have
 * a native session-fork flag (e.g., Antigravity or a Claude thread before its first native turn).
 * Unlike side chat, a forked conversation is a normal writable session that continues independently.
 */
export function buildForkContextBrief(
  thread: Pick<ConversationThread, 'title' | 'provider' | 'rootPath' | 'ownedWorktree' | 'observedLocation'>,
  events: readonly ThreadEvent[]
): string | undefined {
  const transcript = collectTranscriptEntries(events)
  if (!transcript.length) return undefined

  const files = collectTouchedFiles(events)
  const branch = thread.ownedWorktree?.branch ?? null
  const observedCwd = thread.observedLocation?.cwd && thread.observedLocation.cwd !== thread.rootPath ? thread.observedLocation.cwd : null

  const headerLines = [
    '[OXESpace Forked Conversation Context]',
    'This conversation is an independent branch forked from an earlier thread. Continue naturally using your normal configured access and tools.',
    'Use the prior conversation excerpt below as background context.',
    '',
    `Source provider: ${threadAgentName(thread.provider)}`,
    ...(thread.title?.trim() ? [`Parent conversation title: ${sanitizeText(thread.title).slice(0, 200)}`] : []),
    `Workspace root: ${thread.rootPath}`,
    ...(branch ? [`Branch: ${sanitizeText(branch).slice(0, 120)}`] : []),
    ...(observedCwd ? [`Observed directory: ${observedCwd}`] : []),
    ...(files.length ? [`Recent touched files: ${files.join(', ')}`] : [])
  ]

  const header = headerLines.join('\n')
  const closing = '\n[End of Forked Conversation Context]'
  const budget = Math.max(256, FORK_CONTEXT_BRIEF_MAX_CHARS - header.length - closing.length - 32)

  const selected: string[] = []
  let used = 0
  for (let index = transcript.length - 1; index >= 0; index--) {
    const block = `${transcript[index].label}: ${transcript[index].body}`
    const cost = block.length + (selected.length ? 2 : 0)
    if (used + cost > budget) {
      if (!selected.length) selected.push(clipText(block, budget))
      break
    }
    selected.push(block)
    used += cost
  }
  selected.reverse()

  return `${header}\n\nPrior transcript:\n${selected.join('\n\n')}${closing}`
}
