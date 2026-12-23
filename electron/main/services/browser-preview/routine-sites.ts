import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { isSiteOrigin, MAX_SAVED_SITES } from '../../../../shared/browser-sites'
import { readJson, writePrivateJson } from '../private-json'

const DAY = 86_400_000
const MAX_SITES = 8
type Rule = { origin: string; expiresAt: number }

export function localSite(value: string): boolean {
  const url = URL.parse(value)
  return !!url && url.origin === value && ['http:', 'https:'].includes(url.protocol) &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
}

/** Only a preference for a saved profile. Never stores credentials, URLs or execution grants. */
export class RoutineSites {
  private rules: Rule[] = []
  private savedOrigins: string[] = []
  private readonly path: string
  private writing = false

  constructor(directory: string, workspace: string, owner: string) {
    const key = createHash('sha256').update(JSON.stringify([workspace, owner])).digest('hex')
    this.path = join(directory, 'browser-routine-' + key + '.json')
  }

  async load() {
    const data = await readJson(this.path)
    this.savedOrigins = Array.isArray(data?.savedOrigins)
      ? [...new Set<string>(data.savedOrigins.slice(0, MAX_SAVED_SITES).filter(isSiteOrigin))]
      : []
    const now = Date.now()
    this.rules = Array.isArray(data?.sites) ? data.sites.slice(0, MAX_SITES).filter(site =>
      site && typeof site.origin === 'string' && localSite(site.origin) &&
      Number.isSafeInteger(site.expiresAt) && site.expiresAt > now && site.expiresAt <= now + DAY
    ).map(({origin, expiresAt}) => ({origin, expiresAt})) : []
  }

  saved(): string[] {
    return [...this.savedOrigins]
  }

  async saveOrigin(origin: string, enabled: boolean) {
    if (this.writing || !isSiteOrigin(origin)) throw Error('Invalid Browser site')
    const next = this.savedOrigins.filter(value => value !== origin)
    if (enabled) next.push(origin)
    if (next.length > MAX_SAVED_SITES) throw Error('Browser site limit reached')
    await this.persist(this.list(), next)
  }

  list(): Rule[] {
    return this.rules.filter(site => site.expiresAt > Date.now()).map(site => ({...site}))
  }

  allows(origin: string): boolean {
    return !this.writing && this.rules.some(site => site.origin === origin && site.expiresAt > Date.now())
  }

  async update(origin: string | null, enabled: boolean) {
    if (this.writing || (origin === null ? enabled : !localSite(origin))) throw Error('Invalid Browser preference')
    const sites = origin === null ? [] : this.list().filter(item => item.origin !== origin)
    if (enabled && origin) {
      if (sites.length >= MAX_SITES) throw Error('Browser preference limit reached')
      sites.push({origin, expiresAt: Date.now() + DAY})
    }
    if (!enabled) this.rules = sites
    await this.persist(sites, origin === null ? [] : this.savedOrigins)
  }

  private async persist(sites: Rule[], savedOrigins: string[]) {
    this.writing = true
    try {
      await writePrivateJson(this.path, { sites, savedOrigins })
      this.rules = sites
      this.savedOrigins = savedOrigins
    } finally {
      this.writing = false
    }
  }
}
