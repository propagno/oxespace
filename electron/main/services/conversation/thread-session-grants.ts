import type { ThreadRequest } from '../../../../shared/types/thread'
import { alwaysAllowOffer } from '../approvals/always-allow'

/**
 * OXE-531: "Allow in this session". A person allows one command for the rest of this conversation; a later request of the
 * same command in the same conversation is answered without asking. The grant:
 * - is keyed by the conversation id and by the same rule text "Always allow" would save for the project
 *   (always-allow.ts alwaysAllowOffer), so it never reaches another conversation and never widens past that rule;
 * - lives only in this process's memory: no project file, no database row, nothing that survives quitting the app;
 * - ends when the conversation is archived, deleted or quit (ThreadPolicy.endSession);
 * - is offered only when the provider lists a session answer for the request (`acceptForSession`);
 * - is never offered, nor applied, to what "Always allow" refuses (destructive, network, push, code, elevation, compound,
 *   redirect), to a request that steers agents (guarded), to an edited command, or to a command that cannot be undone or
 *   whose risk is high or critical.
 */
export type SessionGrantRefusal = 'notCommand' | 'guarded' | 'edited' | 'notOffered' | 'irreversible'

/** The rule text a request would be granted under, or why it cannot be granted for the session. */
export function sessionGrantKey(request: ThreadRequest): { key: string } | { refusal: SessionGrantRefusal } {
  if (request.kind !== 'approval' || !request.command?.trim()) return { refusal: 'notCommand' }
  // Antigravity answers its own "allow always"; OXESpace never writes a rule for it.
  if (request.nativeMethod === 'session/request_permission') return { refusal: 'notCommand' }
  if (request.policy?.guarded) return { refusal: 'guarded' }
  // The provider's own analysis comes first: it lists a session answer only when remembering this decision is safe
  // (Claude drops it for safety checks and suppressed rules, Codex when it would not remember it either).
  if (!request.availableDecisions?.includes('acceptForSession')) return { refusal: 'notOffered' }
  const impact = request.impact
  if (impact && (!impact.reversible || impact.risk === 'high' || impact.risk === 'critical')) return { refusal: 'irreversible' }
  if (request.policy?.level === 'red' || request.policy?.risk === 'high') return { refusal: 'irreversible' }
  const offer = request.alwaysAllow ?? alwaysAllowOffer(request, request.nativeMethod?.startsWith('item/') ? 'codex' : 'claude')
  return offer.offered ? { key: offer.rule.text } : { refusal: 'notOffered' }
}

export class ThreadSessionGrants {
  private readonly grants = new Map<string, Set<string>>()

  /** Records the grant, or throws with the reason it is refused; nothing is recorded on a refusal. */
  grant(threadId: string, request: ThreadRequest, edited = false): string {
    if (!threadId) throw Error('A session grant needs its conversation')
    if (edited) throw Error('An edited command is approved once, never for the session')
    const found = sessionGrantKey(request)
    if ('refusal' in found) throw Error(found.refusal === 'guarded' ? 'A change to agent instructions, MCP settings or hooks is approved once, never for the session'
      : 'This command cannot be allowed for the session; allow it once')
    const keys = this.grants.get(threadId) ?? new Set<string>()
    keys.add(found.key)
    this.grants.set(threadId, keys)
    return found.key
  }

  /** Whether this conversation allowed this request's rule for its session. */
  allows(threadId: string | undefined, request: ThreadRequest): boolean {
    if (!threadId) return false
    const keys = this.grants.get(threadId)
    if (!keys?.size) return false
    const found = sessionGrantKey(request)
    return 'key' in found && keys.has(found.key)
  }

  /** The rules this conversation allowed for its session. */
  list(threadId: string): string[] { return [...(this.grants.get(threadId) ?? [])] }

  end(threadId: string): void { this.grants.delete(threadId) }
}
