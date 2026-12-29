import { createHash, randomUUID } from 'node:crypto'
import { classifyPreviewUrl } from '../../utils/preview-url'
import type { ApprovalResolvedBy } from '../../../../shared/types/approvals'

/** A login, timeout or revoked grant is not a decision made by the user. */
export function previewApprovalFailure(by?: ApprovalResolvedBy): string {
  if (by === 'user') return 'User declined browser action'
  if (by === 'cancelled') return 'Preview approval cancelled. Check access and inspect again.'
  if (by === 'timeout') return 'Preview approval expired.'
  return 'Preview action was not authorized.'
}

/**
 * Who may act on the agent browser's page (1.5.0 A49, SECURITY S1, S2, S6, HML-711-1/2).
 *
 *   reads      inspect, status, console and network never ask.
 *   loopback   localhost, *.localhost, 127/8 and [::1], written plainly: the first mutating action asks with scope
 *              `session`. The dialog can still choose 'once'. An explicit session grant is bound to the
 *              principal and origin until End, the preview closing or the conversation ending.
 *   elsewhere  every action asks unless the person explicitly granted this origin for the session.
 *   full access  authenticated autonomous actions are approved per invocation, with no reusable grant.
 *   navigate   outside autonomous Full Access, a non-loopback target asks with scope `action` and url = target.
 *
 * A denial grants nothing. Every action is judged on the page's current URL (or the frame's, for an iframe), so a
 * page that left a granted origin by itself asks again. A URL with credentials, or a scheme other than http(s), is
 * refused without asking. The audit gets one row per answer (origin only) and one per End.
 */
export type PreviewGrantScope = 'session' | 'action'
export type PreviewNavigationCause = 'redirect' | 'meta-refresh' | 'script' | 'agent'

export interface PreviewGrantRequest {
  previewSessionId: string
  origin: string
  action: string
  url: string
  scope: PreviewGrantScope
  /** The element label or field name the action targets; never a fill value. */
  label?: string
}
// Legacy boolean responders accept the requested scope. Dialogs specify the scope explicitly.
export type PreviewGrantDecision = boolean | 'session' | 'once'
export type PreviewGrantAsk = (request: PreviewGrantRequest) => Promise<PreviewGrantDecision>

export interface PreviewGrant {
  previewSessionId: string
  origin: string
  scope: 'session'
  grantedAt: number
}

export interface PreviewGrantAuditEntry {
  action: 'preview-grant' | 'preview-end'
  target: string
  outcome: 'ok' | 'refused'
}

export interface PreviewGrantsDeps {
  now?: () => number
  audit?: { record(entry: PreviewGrantAuditEntry): void }
}

export interface PreviewAuthorizeInput {
  previewSessionId: string
  url: string
  action: string
  target?: string
  frameUrl?: string
  /** Main-only decisions. Never accepted from the MCP request. */
  principal?: string
  fullAccess?: boolean
  routineFullAccess?: boolean
  confirmOnce?: boolean
  label?: string
  ask: PreviewGrantAsk
}

export interface PreviewNavigationInput {
  previewSessionId: string
  from: string
  to: string
  cause: PreviewNavigationCause
  ask: PreviewGrantAsk
}

const READ_ACTIONS = new Set(['inspect', 'status', 'console', 'network', 'downloads'])
const LOOPBACK_V4 = /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/
const PLAIN_ASCII = /^[\x21-\x7e]+$/

type Judged = { kind: 'refused' } | { kind: 'loopback' | 'external'; origin: string; href: string }

/** The host as written, after the scheme and its slashes, before the port, path, query or fragment. */
function writtenHost(raw: string): string {
  const afterScheme = raw.slice(raw.indexOf(':') + 1).replace(/^[/\\]*/, '')
  const authority = afterScheme.split(/[/\\?#]/, 1)[0] ?? ''
  if (authority.startsWith('[')) return authority.slice(0, authority.indexOf(']') + 1)
  const colon = authority.lastIndexOf(':')
  return colon === -1 ? authority : authority.slice(0, colon)
}

/** Loopback for a session grant: the shared preview rule, widened to 127/8 written plainly in dotted-quad form. */
export function judgePreviewUrl(raw: string): Judged {
  const classified = classifyPreviewUrl(raw)
  if (classified.kind === 'refused') return { kind: 'refused' }
  const url = new URL(classified.href)
  if (classified.kind === 'local') return { kind: 'loopback', origin: url.origin, href: url.href }
  const plain127 = PLAIN_ASCII.test(raw) && LOOPBACK_V4.test(url.hostname) && writtenHost(raw) === url.hostname
  return { kind: plain127 ? 'loopback' : 'external', origin: url.origin, href: url.href }
}

export class PreviewGrants {
  private readonly now: () => number
  private readonly audit?: PreviewGrantsDeps['audit']
  private readonly grants = new Map<string, Map<string, PreviewGrant>>()
  private readonly principals = new Map<string,Map<string,Set<string>>>()
  private readonly sessions = new Map<string, { automatic: boolean; local: Set<string>; asking: Map<string, Promise<boolean>> }>()

  constructor(deps: PreviewGrantsDeps = {}) {
    this.now = deps.now ?? Date.now
    this.audit = deps.audit
  }

  private session(id: string) {
    let session = this.sessions.get(id)
    if (!session) {
      session = { automatic: true, local: new Set(), asking: new Map() }
      this.sessions.set(id, session)
    }
    return session
  }

  async authorize(input: PreviewAuthorizeInput): Promise<boolean> {
    const page = judgePreviewUrl(input.url)
    // Only the main-process caller can assert effective Full Access for this invocation.
    // Keep URL checks, explicit revocation and the redirect guard independent of the prompt.
    if (input.fullAccess && input.principal && this.session(input.previewSessionId).automatic) {
      if (page.kind === 'refused' || (input.frameUrl !== undefined && judgePreviewUrl(input.frameUrl).kind === 'refused') ||
          (input.action === 'navigate' && judgePreviewUrl(input.target ?? '').kind === 'refused')) return false
      if (page.kind === 'loopback') this.session(input.previewSessionId).local.add(page.origin)
      return true
    }
    // Coalesce session grants only. One-time consent must never authorize a second effect.
    if (page.kind === 'refused' || input.frameUrl !== undefined || input.confirmOnce || !input.principal ||
        input.action === 'navigate' || input.action === 'uploadFile' ||
        (page.kind === 'loopback' && input.routineFullAccess && this.sessions.get(input.previewSessionId)?.automatic !== false) ||
        READ_ACTIONS.has(input.action))
      return this.decide(input)
    // A new grant generation must never wait for an obsolete prompt or
    // inherit its answer, even if the session ID and origin are reused.
    const session = this.session(input.previewSessionId)
    const key = JSON.stringify([input.principal, page.origin])
    while (session.asking.has(key)) {
      const granted = await session.asking.get(key)
      if (!granted || this.sessions.get(input.previewSessionId) !== session) return false
      if (this.principals.get(input.previewSessionId)?.get(page.origin)?.has(input.principal)) return true
      // A one-time answer covers the first caller alone. Queue the next question
      // unless another caller has already started one for this principal.
    }
    const decision = this.decide(input)
    session.asking.set(key, decision)
    try { return await decision && this.sessions.get(input.previewSessionId) === session }
    finally { session.asking.delete(key) }
  }

  private async decide(input: PreviewAuthorizeInput): Promise<boolean> {
    if (READ_ACTIONS.has(input.action)) return true
    const current = judgePreviewUrl(input.frameUrl ?? input.url)
    if (current.kind === 'refused') return false
    if (input.frameUrl !== undefined && judgePreviewUrl(input.url).kind === 'refused') return false
    const id = input.previewSessionId
    const validGrant = () => this.grants.get(id)?.has(current.origin) && this.principals.get(id)?.get(current.origin)?.has(input.principal ?? '')
    const session = this.session(id)
    const ask = async (origin: string, url: string, scope: PreviewGrantScope) => {
      const decision = await this.askOnce(input, { origin, url, scope })
      if (this.sessions.get(id) !== session) return false
      if (decision === false) {
        // Retire this generation as well. A later answer from a concurrent
        // question must not recreate consent after a denial.
        this.sessions.set(id, { automatic: false, local: session.local, asking: new Map() })
        this.grants.get(id)?.delete(origin)
        this.principals.get(id)?.delete(origin)
      }
      return decision
    }
    if (input.action === 'navigate') {
      const target = judgePreviewUrl(input.target ?? '')
      if (target.kind === 'refused') return false
      if (target.kind !== 'loopback' || input.confirmOnce) {
        return (await ask(target.origin, target.href, 'action')) !== false && this.sessions.get(id) === session
      }
    }
    if (input.action === 'uploadFile' || input.confirmOnce) {
      return (await ask(current.origin, current.href, 'action')) !== false && this.sessions.get(id) === session
    }
    if (current.kind === 'loopback') {
      if (validGrant()) return true
      if (session.automatic && input.routineFullAccess && input.frameUrl === undefined) {
        session.local.add(current.origin)
        return true
      }
      const decision = await ask(current.origin, current.href, 'session')
      if (this.sessions.get(id) !== session) return false
      if (decision === 'session' || decision === true) this.keep(input.previewSessionId, current.origin, input.principal)
      return decision !== false
    }
    if (validGrant()) return true
    const decision = await ask(current.origin, current.href, 'action')
    if (this.sessions.get(id) !== session) return false
    // External origins remember a session grant ONLY when the person explicitly chose the origin-session option
    // ('session'). Plain `true` remains single-action (preserves A49). Navigating away or clicking End revokes it.
    if (decision === 'session') this.keep(input.previewSessionId, current.origin,input.principal)
    return decision !== false
  }

  /**
   * A page-driven move (a redirect, a meta refresh, a script setting the location) from a local page to an external
   * origin asks like an agent navigate.
   */
  async checkNavigation(input: PreviewNavigationInput): Promise<boolean> {
    const to = judgePreviewUrl(input.to)
    if (to.kind === 'refused') return false
    if (to.kind === 'loopback') return true
    const from = judgePreviewUrl(input.from)
    if (from.kind !== 'loopback') return true
    const session = this.session(input.previewSessionId)
    return (await this.askOnce(
      { previewSessionId: input.previewSessionId, action: 'navigate', ask: input.ask },
      { origin: to.origin, url: to.href, scope: 'action' }
    )) !== false && this.sessions.get(input.previewSessionId) === session
  }

  /** Whether a page-driven move leaves a granted loopback origin for an external origin: decided synchronously. */
  navigationNeedsAsk(input: { previewSessionId: string; from: string; to: string }): boolean {
    const to = judgePreviewUrl(input.to)
    if (to.kind !== 'external') return false
    const from = judgePreviewUrl(input.from)
    return from.kind === 'loopback' && (this.grants.get(input.previewSessionId)?.has(from.origin) === true ||
      this.sessions.get(input.previewSessionId)?.local.has(from.origin) === true)
  }

  /** A window the page opened (window.open, target=_blank) is a new preview session, with no grant. */
  openedFrom(previewSessionId: string): string {
    return `${previewSessionId}:opened:${randomUUID()}`
  }

  list(previewSessionId: string): PreviewGrant[] {
    return [...(this.grants.get(previewSessionId)?.values() ?? [])].map(grant => ({ ...grant }))
  }

  /** The window's End: the session's grants go at once, and the audit records it. */
  revoke(previewSessionId: string): void {
    this.sessions.set(previewSessionId, { automatic: false, local: new Set(), asking: new Map() })
    this.grants.delete(previewSessionId)
    this.principals.delete(previewSessionId)
    this.audit?.record({ action: 'preview-end', target: previewSessionId, outcome: 'ok' })
  }

  /** The preview session itself ended (its tab or window closed, the conversation ended). */
  endSession(previewSessionId: string): void {
    this.sessions.delete(previewSessionId)
    this.grants.delete(previewSessionId)
    this.principals.delete(previewSessionId)
  }

  private keep(previewSessionId: string, origin: string, principal=''): void {
    const map=this.principals.get(previewSessionId) ?? new Map<string,Set<string>>()
    const identities=map.get(origin) ?? new Set<string>()
    if(identities.size>=64) identities.clear()
    identities.add(principal)
    map.set(origin,identities)
    this.principals.set(previewSessionId,map)
    const forSession = this.grants.get(previewSessionId) ?? new Map<string, PreviewGrant>()
    forSession.set(origin, { previewSessionId, origin, scope: 'session', grantedAt: this.now() })
    this.grants.set(previewSessionId, forSession)
  }

  private async askOnce(
    input: { previewSessionId: string; action: string; label?: string; ask: PreviewGrantAsk },
    request: { origin: string; url: string; scope: PreviewGrantScope }
  ): Promise<PreviewGrantDecision> {
    let decision: PreviewGrantDecision = false
    try {
      const raw = await input.ask({
        previewSessionId: input.previewSessionId,
        origin: request.origin,
        action: input.action,
        url: request.url,
        scope: request.scope,
        ...(input.label !== undefined ? { label: input.label } : {})
      })
      decision = raw === 'session' || raw === 'once' ? raw : raw === true
    } finally {
      this.audit?.record({ action: 'preview-grant', target: request.origin, outcome: decision !== false ? 'ok' : 'refused' })
    }
    return decision
  }
}

let auditSink: ((entry: PreviewGrantAuditEntry) => void) | null = null
/** Main wires the person-action audit once the database is open. */
export function setPreviewGrantAudit(record: ((entry: PreviewGrantAuditEntry) => void) | null): void {
  auditSink = record
}

/** The app's one set of agent browser grants, shared by the automation and the window's End. */
export const previewGrants = new PreviewGrants({ audit: { record: entry => { auditSink?.(entry) } } })

export function safePageUrl(raw: string): string {
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Only HTTP(S) pages without embedded credentials are supported')
  // Bind approval to the full route without sending query or fragment values to the agent.
  const privateRoute = `${url.search}${url.hash}`
  return `${url.origin}${url.pathname}${privateRoute ? `?route=${createHash('sha256').update(privateRoute).digest('hex').slice(0, 16)}` : ''}`
}

export function checkedUrl(raw: string, allowExternal: boolean): string {
  const url = new URL(raw)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Preview accepts HTTP(S) URLs without embedded credentials')
  if (!allowExternal && judgePreviewUrl(url.href).kind !== 'loopback') throw new Error('Enable External preview to open this site')
  return url.href
}
