import { createHash } from 'node:crypto'
import type { WebContents } from 'electron'
import type { BrowserProfileSlot } from '../../../../shared/types/browser-preview'
import type { ExecutionOwner } from '../execution-registry'
import { NetworkLog } from './preview-observe'

type Resource = {name:string;duration:number;transferSize:number;responseStatus?:number}
type Evidence = {
  signal: AbortSignal
  owner?: ExecutionOwner
  log: NetworkLog
  captures: Array<{width:number;height:number;redactions:number}>
  consoleErrors: number
  account?: 'label_visible' | 'not_confirmed' | 'profile_mismatch'
}
const methods = new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'])
const measurement = (value: number | null) => value !== null && Number.isFinite(value) && value >= 0 ? Math.round(value) : null
const httpStatus = (value?: number | null) => value && value >= 100 && value <= 599 && Number.isInteger(value) ? value : null

// Group endpoints without echoing arbitrary path segments, queries or fragments from the site.
function endpoint(raw: string, origin: string) {
  const url = URL.parse(raw)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.origin !== origin || url.username || url.password) return null
  return (origin.length <= 64 ? origin : '') + '/#resource-' + createHash('sha256').update(url.pathname).digest('hex').slice(0, 12)
}

export function networkEvidence(page: string, resources: Resource[], evidence?: Evidence) {
  const {origin} = new URL(page)
  const requests = (evidence?.log.rows() ?? []).flatMap(row => {
    const url = endpoint(row.url, origin)
    if (!url) return []
    const status = httpStatus(row.status)
    const outcome = row.failed ?? (status === null ? 'pending' : status >= 400 ? 'http_error' : 'response')
    return [{url, method: methods.has(row.method) ? row.method : 'OTHER', status, durationMs:measurement(row.ms), outcome}]
  }).slice(-50)
  const timings = resources.slice(-50).flatMap(item => {
    const url = endpoint(item.name, origin)
    return url ? [{url, durationMs:measurement(item.duration), transferBytes:measurement(item.transferSize), status:httpStatus(item.responseStatus)}] : []
  })
  const statuses = [...requests,...timings].map(r => r.status)
  return {
    resources: timings, requests,
    report: {
      observed: requests.length,
      httpErrors: requests.filter(r => r.outcome === 'http_error').length,
      failed: requests.filter(r => r.outcome === 'error').length,
      canceled: requests.filter(r => r.outcome === 'canceled').length,
      unauthorizedObserved: statuses.includes(401), forbiddenObserved: statuses.includes(403),
      consoleErrors: evidence?.consoleErrors ?? 0,
      captures: evidence?.captures ?? [],
      lastAccountCheck: evidence?.account ?? 'not_checked'
    },
    note: 'Same-origin only. Requests cover up to 50 observed in this access window. Resource timings for the current document may overlap. Paths are pseudonymous. No headers or bodies. Status alone does not confirm identity.'
  }
}

// Per-document window. Revocation, navigation, pause and a new execution discard the previous observations.
export class BrowserEvidence {
  private current = new WeakMap<WebContents, Evidence>()

  begin(guest: WebContents, signal: AbortSignal, owner?: ExecutionOwner) {
    const previous = this.current.get(guest)
    if (previous && previous.signal === signal && previous.owner === owner) return previous
    const evidence: Evidence = {signal, owner, log:new NetworkLog(), captures:[], consoleErrors:0}
    this.current.set(guest,evidence)
    return evidence
  }

  assertAccount(guest: WebContents, owner?: ExecutionOwner) {
    const evidence = this.current.get(guest)
    if (evidence && evidence.owner === owner && !evidence.signal.aborted &&
        evidence.account && evidence.account !== 'label_visible') throw Error('Preview account check required')
  }

  observe(guest: WebContents, method: string, params: Record<string,unknown>, consoleError: boolean) {
    const evidence = this.current.get(guest)
    if (!evidence || evidence.signal.aborted) return
    if (consoleError) evidence.consoleErrors++
    if (method.startsWith('Network.')) evidence.log.add({method,params})
  }

  captured(guest: WebContents, width:number, height:number, redactions:number) {
    const evidence = this.current.get(guest)
    if (!evidence || evidence.signal.aborted) return
    evidence.captures.push({width,height,redactions})
    if (evidence.captures.length > 8) evidence.captures.shift()
  }
}

export function checkAccount(slot: BrowserProfileSlot | undefined, expected: BrowserProfileSlot, visible: boolean) {
  if (slot !== expected) return {accountCheck:'profile_mismatch' as const, next:'Stop. Ask the user to select the intended Browser login profile on one blank tab and sign in manually.'}
  if (!visible) return {accountCheck:'not_confirmed' as const, next:'Stop. Ask the user to confirm the signed-in account in the Browser. Never request credentials.'}
  return {accountCheck:'label_visible' as const, next:'An exact visible account label matched. Confirm the expected application state before acting.'}
}
