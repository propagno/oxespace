import { app, type WebContents } from 'electron'
import type { BrowserPreviewSessionState, SavedSiteInput } from '../../../../shared/types/browser-preview'
import { isSiteOrigin, siteOrigin } from '../../../../shared/browser-sites'
import { previewSessionFor } from '../browser-preview-security'
import { RoutineSites } from './routine-sites'

type State = BrowserPreviewSessionState

export class BrowserProfiles {
  private readonly profiles = new WeakMap<State, {workspaceId: string; sites: RoutineSites}>()
  readonly busy = new Set<string>()

  get(state: State) {
    return this.profiles.get(state)
  }

  async change(state: State, workspaceId: string, choice: 'saved' | 'temporary' | 'qa' | 'clear') {
    const { ownerKey } = state
    this.profiles.delete(state)
    delete state.qaProfile
    delete state.networkMode
    delete state.savedProfile
    delete state.observeBackground
    if (choice === 'qa') state.qaProfile = true
    if (choice !== 'saved' && choice !== 'clear') return
    this.busy.add(ownerKey)
    try {
      const sites = new RoutineSites(app.getPath('userData'), workspaceId, ownerKey)
      if (choice === 'saved') {
        await sites.load()
        this.profiles.set(state, {workspaceId, sites})
        state.savedProfile = true
      } else {
        await sites.update(null, false)
        const target = previewSessionFor(ownerKey, workspaceId)
        await target.closeAllConnections()
        await target.clearStorageData()
        await target.clearAuthCache()
        await target.clearCache()
      }
    } finally {
      this.busy.delete(ownerKey)
    }
  }

  validate(state: State | undefined, input: SavedSiteInput, guest?: WebContents) {
    const { ownerKey, tabId, origin, operation } = input
    const profile = state && this.get(state)
    if (!state?.savedProfile || !profile || state.activeTabId !== tabId || this.busy.has(ownerKey) ||
        !isSiteOrigin(origin)) throw Error('Invalid saved Browser site')
    if (operation === 'save') {
      if (!guest || guest.isDestroyed() || guest.isLoading() || siteOrigin(guest.getURL()) !== origin)
        throw Error('Browser site changed')
    } else if ((operation !== 'forget' && operation !== 'reopen') || !profile.sites.saved().includes(origin)) {
      throw Error('Unknown Browser site')
    }
    return profile
  }
}
