import { describe, expect, it, vi } from 'vitest'

// Only the access rules are under test: Electron's views are faked as plain objects in the service's maps.
vi.mock('electron', () => ({ app: {}, BrowserWindow: class {}, clipboard: {}, ClipboardItem: class {}, ipcMain: { handle: vi.fn(), on: vi.fn() }, WebContentsView: class {} }))
vi.mock('../../electron/main/services/browser-preview-security', () => ({ guestProbeWebPreferences: vi.fn(), previewSessionFor: vi.fn(), securePreviewGuest: vi.fn() }))
vi.mock('../../electron/main/ipc/ipc-sender-guard', () => ({ trustPreviewGuest: vi.fn() }))

const { BrowserPreviewService } = await import('../../electron/main/services/browser-preview.service')

type FakeTab = { tabId: string; visible: boolean; agentAccess: boolean; destroyed?: boolean }
const window = { id: 1 }
function service(tabs: FakeTab[], activeTabId = tabs[0]?.tabId) {
  const s = new BrowserPreviewService()
  const inner = s as unknown as { tabs: Map<string, unknown>; tabSessions: Map<string, { activeTabId?: string; tabs: {id:string}[] }> }
  for (const tab of tabs) inner.tabs.set(`1:ws:${tab.tabId}`, { window, ownerKey: 'ws', workspaceId: 'ws', tabId: tab.tabId, allowExternal: false, agentAccess: tab.agentAccess, visible: tab.visible, lease: 'l',
    view: { webContents: { isDestroyed: () => tab.destroyed === true, id: tab.tabId, getURL: () => 'http://localhost/' } } })
  inner.tabSessions.set('1:ws', { activeTabId, tabs:tabs.map(tab=>({id:tab.tabId})) })
  return { s, tab: (id: string) => inner.tabs.get(`1:ws:${id}`) as { agentAccess: boolean; visible: boolean } }
}

describe('a covered preview with access waits, nothing else does (#243)', () => {
  it('reports actionable state without looking into another conversation', () => {
    const { s, tab } = service([{ tabId: 'a', visible: true, agentAccess: false }])
    const state = () => s.automationAvailability('ws', { kind: 'pane', id: 'p' })
    expect(s.automationAvailability('ws', { kind: 'thread', id: 'other' })).toBe('closed')
    expect(state()).toBe('access_required')
    tab('a').agentAccess = true
    expect(state()).toBe('ready')
    tab('a').visible = false
    expect(state()).toBe('covered')
  })
  it('a visible tab with access is the active one; covered only while it is hidden', () => {
    const { s, tab } = service([{ tabId: 'a', visible: true, agentAccess: true }])
    expect(s.activeFor('ws')?.tabId).toBe('a')
    expect(s.coveredWithAccess('ws')).toBe(false)
    tab('a').visible = false
    expect(s.activeFor('ws')).toBeNull()
    expect(s.coveredWithAccess('ws')).toBe(true)
  })

  it('access off, no tab or a destroyed tab is never covered, so an action refuses at once', () => {
    expect(service([{ tabId: 'a', visible: false, agentAccess: false }]).s.coveredWithAccess('ws')).toBe(false)
    expect(service([]).s.coveredWithAccess('ws')).toBe(false)
    expect(service([{ tabId: 'a', visible: false, agentAccess: true, destroyed: true }]).s.coveredWithAccess('ws')).toBe(false)
  })

  it('access turned off while covered ends the wait', () => {
    const { s, tab } = service([{ tabId: 'a', visible: false, agentAccess: true }])
    expect(s.coveredWithAccess('ws')).toBe(true)
    tab('a').agentAccess = false
    expect(s.coveredWithAccess('ws')).toBe(false)
  })

  it('a background tab with access does not count as covered (security review L2)', () => {
    const { s } = service([{ tabId: 'a', visible: true, agentAccess: false }, { tabId: 'b', visible: false, agentAccess: true }], 'a')
    expect(s.coveredWithAccess('ws')).toBe(false)
  })

  it('another owner or workspace never sees this preview', () => {
    const { s } = service([{ tabId: 'a', visible: false, agentAccess: true }])
    expect(s.coveredWithAccess('other')).toBe(false)
    expect(s.coveredWithAccess('ws', { kind: 'thread', id: 't1' })).toBe(false)
  })

  it('parallel workspace hidden in background (backgroundActive=true) stays reachable by its own agent while keeping modal-covered null', () => {
    const { s, tab } = service([{ tabId: 'a', visible: true, agentAccess: true }])
    const activeTab = tab('a') as { agentAccess: boolean; visible: boolean; backgroundActive?: boolean; view?: { setVisible: ReturnType<typeof vi.fn> } }
    activeTab.view = { setVisible: vi.fn(), webContents: { isDestroyed: () => false, id: 'a' } } as never
    s.bounds(window as never, { ownerKey: 'ws', tabId: 'a', x: 0, y: 0, width: 0, height: 0, visible: false, backgroundActive: true })
    expect(s.activeFor('ws')?.tabId).toBe('a')
    // Covered by a modal (backgroundActive absent/false) still blocks activeFor
    s.bounds(window as never, { ownerKey: 'ws', tabId: 'a', x: 0, y: 0, width: 0, height: 0, visible: false })
    expect(s.activeFor('ws')).toBeNull()
  })
})

describe('WebPreview bounds zoom scaling and benign ERR_CACHE_MISS filtering', () => {
  it('keeps a stale conversation behind a newer overlapping view and allows split views', () => {
    const s = new BrowserPreviewService()
    const focus = vi.fn()
    const win = {id:1,getContentBounds:()=>({width:1600,height:900}),webContents:{focus}}
    const data = s as unknown as { tabs:Map<string,unknown>;tabSessions:Map<string,unknown> }
    const register = (ownerKey:string) => {
      const setVisible=vi.fn()
      const box={x:0,y:0,width:400,height:400}
      data.tabs.set('1:'+ownerKey+':t',{window:win,ownerKey,tabId:'t',visible:false,
        view:{webContents:{isFocused:()=>true,isDestroyed:()=>false},setBounds:(value:typeof box)=>Object.assign(box,value),getBounds:()=>box,setVisible}})
      data.tabSessions.set('1:'+ownerKey,{activeTabId:'t',tabs:[{id:'t'}]})
      return setVisible
    }
    const a=register('a'), b=register('b')
    const show=(ownerKey:string,sequence:number,x=0,visible=true)=>s.bounds(win as never,{ownerKey,tabId:'t',x,y:0,width:400,height:400,visible,sequence})
    show('a',1)
    show('b',3)
    expect(a).toHaveBeenLastCalledWith(false)
    show('a',2)
    expect(a).toHaveBeenLastCalledWith(false)
    show('a',4,401)
    expect(a).toHaveBeenLastCalledWith(true)
    expect(b).toHaveBeenLastCalledWith(true)
    show('b',5,0,false)
    expect(focus).toHaveBeenCalled()
  })
  it('scales renderer CSS bounds by window zoomFactor (e.g. 1.1x) into DIP coordinates for WebContentsView.setBounds', () => {
    const s = new BrowserPreviewService()
    const setBounds = vi.fn()
    const setVisible = vi.fn()
    const fakeWindow = {
      id: 7,
      isDestroyed: () => false,
      getContentBounds: () => ({ x: 0, y: 0, width: 1600, height: 900 }),
      webContents: { getZoomFactor: () => 1.1, send: vi.fn() }
    }
    const inner = s as unknown as { tabs: Map<string, unknown>; tabSessions: Map<string, { activeTabId?: string; tabs: {id:string}[] }> }
    inner.tabs.set('7:ws:tab-1', {
      window: fakeWindow, ownerKey: 'ws', workspaceId: 'ws', tabId: 'tab-1',
      allowExternal: false, agentAccess: false, visible: false, lease: 'l',
      view: {
        setBounds,
        setVisible,
        webContents: { isDestroyed: () => false, id: 99 }
      }
    })
    inner.tabSessions.set('7:ws', { activeTabId: 'tab-1', tabs:[{id:'tab-1'}] })

    // Renderer measures 900x100..400x600 in CSS pixels under 1.1x zoom -> DIP must be 990x110..440x660.
    s.bounds(fakeWindow as never, { ownerKey: 'ws', tabId: 'tab-1', x: 900, y: 100, width: 400, height: 600, visible: true })
    expect(setBounds).toHaveBeenCalledWith({ x: 990, y: 110, width: 440, height: 660 })
    expect(setVisible).toHaveBeenCalledWith(true)
  })

  it('ignores benign net::ERR_CACHE_MISS font probes in watchSessionNetwork while still emitting real network failures', () => {
    const s = new BrowserPreviewService()
    const sent: Array<{ channel: string; payload: unknown }> = []
    const fakeWindow = {
      id: 9,
      isDestroyed: () => false,
      webContents: { send: (channel: string, payload: unknown) => { sent.push({ channel, payload }) } }
    }
    const inner = s as unknown as {
      tabs: Map<string, unknown>
      watchSessionNetwork(session: unknown): void
    }
    inner.tabs.set('9:ws:tab-1', {
      window: fakeWindow, ownerKey: 'ws', workspaceId: 'ws', tabId: 'tab-1',
      allowExternal: false, agentAccess: false, visible: true, lease: 'l',
      view: { webContents: { isDestroyed: () => false, id: 505 } }
    })

    let onError!: (details: Record<string, unknown>) => void
    const fakeSession = {
      webRequest: {
        onCompleted: vi.fn(),
        onErrorOccurred: (cb: (details: Record<string, unknown>) => void) => { onError = cb }
      }
    }
    inner.watchSessionNetwork(fakeSession)

    // Benign cache miss on Google Fonts woff2 must NOT fire a page-error network event.
    onError({
      webContentsId: 505,
      method: 'GET',
      url: 'https://fonts.gstatic.com/s/ibmplexmono/v23/test.woff2',
      resourceType: 'font',
      error: 'net::ERR_CACHE_MISS'
    })
    expect(sent).toEqual([])

    // Real network failure still emits cleanly.
    onError({
      webContentsId: 505,
      method: 'GET',
      url: 'http://localhost:5199/api/health',
      resourceType: 'xhr',
      error: 'net::ERR_CONNECTION_REFUSED'
    })
    expect(sent).toHaveLength(1)
    expect(sent[0].payload).toMatchObject({
      type: 'network',
      row: { method: 'GET', status: null, failed: 'error', errorText: 'net::ERR_CONNECTION_REFUSED' }
    })
  })
})
