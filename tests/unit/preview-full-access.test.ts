import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceAccessLevel } from '../../shared/access-ceiling'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { findTool, type ToolContext } from '../../electron/main/mcp-internal/tool-registry'
import { PreviewAutomation } from '../../electron/main/services/browser-preview/preview-automation'
import { previewGrants, PreviewGrants } from '../../electron/main/services/browser-preview/preview-grants'

const mocks = vi.hoisted(() => ({
  sites: vi.fn(), assisted: vi.fn(), ask: vi.fn(), policy: vi.fn(), activeFor: vi.fn(), covered: vi.fn(), emit: vi.fn(),
  capture: vi.fn(), release: vi.fn()
}))
vi.mock('../../electron/main/services/browser-preview/debugger-broker', () => ({
  brokerForGuest: () => ({ state: () => ({ devToolsOpen: false }), acquire: () => ({ release: mocks.release }), capture: mocks.capture })
}))
vi.mock('../../electron/main/services/approvals', () => ({ approvalCenter: { ask: mocks.ask } }))
vi.mock('../../electron/main/services/approvals/agent-permissions', () => ({ activeHostDecision: mocks.policy }))
vi.mock('../../electron/main/services/browser-preview.service', () => ({
  browserPreviewService: {
    prefersRoutine: mocks.sites, isAssisted: mocks.assisted, activeFor: mocks.activeFor, coveredWithAccess: mocks.covered, sessionId: () => 'preview',
    emitToTab: mocks.emit, isAutonomousAccess: () => true, automationAvailability: () => 'ready'
  }
}))

const local = 'http://localhost:5173/'
const remote = 'https://example.org/'
const tool = findTool('oxespace_preview_interact')!
beforeEach(() => {
  vi.resetAllMocks()
  mocks.ask.mockResolvedValue({ intent: 'deny', optionId: 'deny' })
  mocks.policy.mockReturnValue('allow')
})
afterEach(() => {
  previewGrants.endSession('preview')
  vi.useRealTimers()
})

function fixture(access?: WorkspaceAccessLevel, ceiling: WorkspaceAccessLevel = 'full-access', url = local) {
  const executions = new ExecutionRegistry()
  const owner = { kind: 'thread' as const, id: 't' }
  const workspaceId = 'thread:p'
  const env = executions.register({ owner, workspaceId, cwd: process.cwd(), access })
  const workspace = { rootPath: executions.forOwner(owner)!.canonicalRoot, accessCeiling: ceiling }
  const preview = new PreviewAutomation()
  const ctx = {
    executions, workspaceId, executionId: env.OXESPACE_EXECUTION_ID, executionToken: env.OXESPACE_EXECUTION_TOKEN,
    workspaceServ: { list: () => [workspace] }, documentation: async () => ({ preview })
  } as unknown as ToolContext
  const guest = {
    id: 1, on: vi.fn(), once: vi.fn(), isDestroyed: () => false, getURL: () => url, focus: vi.fn(),
    getTitle: () => 'Title', isLoading: () => false, sendInputEvent: vi.fn(), insertText: vi.fn().mockResolvedValue(undefined), capturePage: vi.fn(),
    executeJavaScriptInIsolatedWorld: vi.fn().mockResolvedValue({ __oxeOk: true, value: { x: 1, y: 2, label: 'Search', type: 'text' } })
  }
  mocks.activeFor.mockReturnValue({ guest, window: {}, tabId: 'tab', ownerKey: 'thread:t', external: true })
  const run = (action: string, options: Record<string, unknown> = {}) =>
    tool.handler({ action, expectedUrl: url, selector: '#field', ...options }, ctx)
  return { run, guest, workspace, ctx, end: () => executions.endOwner(owner) }
}

describe('authenticated browser actions', () => {
  it('offers a session on localhost, honors once, then reuses explicit consent for routine actions only', async () => {
    const f = fixture('workspace-write')
    mocks.ask.mockResolvedValueOnce({ intent: 'allow', optionId: 'allow-once' })
    expect((await f.run('hover')).isError).not.toBe(true)
    expect(mocks.ask.mock.calls[0][0].options.map((option: { id: string }) => option.id))
      .toEqual(['deny', 'allow-once', 'allow-origin-session'])
    expect(previewGrants.list('preview')).toEqual([])

    mocks.ask.mockResolvedValueOnce({ intent: 'allow', optionId: 'allow-origin-session' })
    expect((await f.run('scroll')).isError).not.toBe(true)
    for (let i = 0; i < 100; i++) {
      expect((await f.run('hover')).isError).not.toBe(true)
    }
    expect(mocks.ask).toHaveBeenCalledTimes(2)
    expect(previewGrants.list('preview')).toMatchObject([{ origin: 'http://localhost:5173' }])
    mocks.assisted.mockReturnValue(true)
    expect((await f.run('hover')).isError).toBe(true)
    expect(mocks.ask.mock.calls[2][0].options.map((option: { id: string }) => option.id))
      .toEqual(['deny', 'allow-once'])
    expect(previewGrants.list('preview')).toEqual([])
  })

  it('does not offer the session for an unclassified click in assisted mode', async () => {
    const f = fixture('full-access')
    mocks.assisted.mockReturnValue(true)
    f.guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({ __oxeOk: true, value: { label: 'Details', routine: false } })
    expect((await f.run('click')).isError).toBe(true)
    expect(mocks.ask.mock.calls[0][0].options).toHaveLength(2)
    expect(f.guest.sendInputEvent).not.toHaveBeenCalled()
  })

  it('honors a routine preference only for eligible local actions while current', async () => {
    const f = fixture('workspace-write')
    mocks.sites.mockReturnValue(true)
    expect((await f.run('hover')).isError).not.toBe(true)
    expect(mocks.sites).toHaveBeenCalledWith(expect.anything(), 'thread:t', 'http://localhost:5173')
    expect(mocks.ask).not.toHaveBeenCalled()
    expect(previewGrants.list('preview')).toEqual([])
    mocks.assisted.mockReturnValue(true)
    expect((await f.run('scroll')).isError).toBe(true)
    expect(mocks.ask).toHaveBeenCalledOnce()
  })

  it.each(['read-only','explicit ask','expiry','external','destructive'])('does not carry a routine preference into %s', async scenario => {
    const f = fixture('workspace-write',scenario === 'read-only' ? 'read-only' : 'full-access',scenario === 'external' ? remote : local)
    mocks.sites.mockReturnValue(true)
    if (scenario === 'explicit ask') mocks.policy.mockReturnValue('ask')
    if (scenario === 'expiry') mocks.sites.mockReturnValue(false).mockReturnValueOnce(true)
    if (scenario === 'destructive') f.guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({ __oxeOk:true, value:{label:'Delete',routine:false} })
    expect((await f.run(scenario === 'destructive' ? 'click' : 'hover')).isError).toBe(true)
    expect(f.guest.sendInputEvent).not.toHaveBeenCalled()
  })

  it.each([local, remote])('approves non-routine controls only for the current Full Access execution on %s', async url => {
    const f = fixture('full-access','full-access',url)
    f.guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({ __oxeOk:true, value:{label:'Details',routine:false} })
    expect((await f.run('click')).isError).not.toBe(true)
    expect((await f.run('pressKey',{key:'Enter'})).isError).not.toBe(true)
    expect(mocks.ask).not.toHaveBeenCalled()
    expect(f.guest.sendInputEvent).toHaveBeenCalled()
    expect(previewGrants.list('preview')).toEqual([])
    f.workspace.accessCeiling = 'workspace-write'
    expect((await f.run('hover')).isError).toBe(true)
    expect(mocks.ask).toHaveBeenCalledOnce()
  })

  it('automates scoped actions without blessing other origins, forbidden URLs or ambient callers', async () => {
    const grants = new PreviewGrants()
    const ask = vi.fn(async()=>false)
    const request = {previewSessionId:'x',url:remote,principal:'active',fullAccess:true,confirmOnce:true,ask}
    for (const action of ['click','pressKey','uploadFile','drag','selectOption','navigate']) {
      expect(await grants.authorize({...request,action,target:'https://example.com/'})).toBe(true)
    }
    expect(await grants.authorize({...request,action:'navigate',target:'file:///etc/passwd'})).toBe(false)
    expect(await grants.authorize({...request,action:'click',frameUrl:'data:text/html,hi'})).toBe(false)
    expect(grants.list('x')).toEqual([])
    expect(ask).not.toHaveBeenCalled()
    expect(await grants.authorize({...request,principal:undefined,action:'click'})).toBe(false)
    expect(ask).toHaveBeenCalledOnce()
  })

  it('repeats routine local actions without asking or minting a reusable grant', async () => {
    const f = fixture('full-access')
    for (const action of ['hover', 'scroll', 'fill']) expect((await f.run(action, { text: 'fixture' })).isError).not.toBe(true)
    expect(f.guest.insertText).toHaveBeenCalledOnce()
    expect(mocks.ask).not.toHaveBeenCalled()
    expect(previewGrants.list('preview')).toEqual([])
    expect(previewGrants.navigationNeedsAsk({ previewSessionId: 'preview', from: local, to: remote })).toBe(true)
    f.end()
    expect((await f.run('hover')).isError).toBe(true)
  })

  it.each([undefined, 'workspace-write'] as const)('does not infer Full Access from the ceiling or caller hint (%s)', async access => {
    const f = fixture(access)
    f.ctx.sessionAccess = 'full-access'
    expect((await f.run('hover')).isError).toBe(true)
    expect(mocks.ask).toHaveBeenCalledOnce()
    expect(f.guest.sendInputEvent).not.toHaveBeenCalled()
    expect((await f.run('hover', { access: 'full-access' })).isError).toBe(true)
    expect(mocks.ask).toHaveBeenCalledOnce()
  })

  it('respects the workspace ceiling, explicit session restriction and changes during approval', async () => {
    const f = fixture('full-access', 'workspace-write')
    mocks.ask.mockImplementationOnce(async () => {
      f.workspace.accessCeiling = 'read-only'
      return { intent: 'allow' }
    })
    expect((await f.run('hover')).isError).toBe(true)
    expect(mocks.ask).toHaveBeenCalledOnce()
    expect((await f.run('status')).isError).not.toBe(true)
    expect((await f.run('fill', { text: 'fixture' })).isError).toBe(true)
    f.workspace.accessCeiling = 'full-access'
    f.ctx.sessionAccess = 'read-only'
    expect((await f.run('scroll')).isError).toBe(true)
    expect(f.guest.sendInputEvent).not.toHaveBeenCalled()
    expect(f.guest.insertText).not.toHaveBeenCalled()
  })

  it('keeps external consent origin-specific and never reuses it for destructive controls or submission', async () => {
    const f = fixture('workspace-write', 'full-access', remote)
    mocks.ask.mockResolvedValueOnce({ intent: 'allow', optionId: 'allow-origin-session' })
    await f.run('hover')
    await f.run('scroll')
    expect(mocks.ask).toHaveBeenCalledOnce()
    f.guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({ __oxeOk: true, value: { label: 'Excluir', routine: false } })
    expect((await f.run('click')).isError).toBe(true)
    expect(mocks.ask.mock.calls[1][0].text).toContain('Excluir')
    expect((await f.run('pressKey', { key: 'Enter' })).isError).toBe(true)
    expect(mocks.ask).toHaveBeenCalledTimes(3)
    expect(f.guest.sendInputEvent).toHaveBeenCalledTimes(2)
  })

  it('refuses a blocked site and respects explicit ask and denial even for a routine action', async () => {
    const f = fixture('full-access')
    mocks.policy.mockReturnValue('deny')
    expect((await f.run('hover')).isError).toBe(true)
    expect((await f.run('navigate', { url: remote })).isError).toBe(true)
    expect(mocks.ask).not.toHaveBeenCalled()
    mocks.policy.mockReturnValue('ask')
    expect((await f.run('hover')).isError).toBe(true)
    mocks.policy.mockReturnValue('allow')
    expect((await f.run('hover')).isError).toBe(true)
    expect(mocks.ask).toHaveBeenCalledTimes(2)
    expect(f.guest.sendInputEvent).not.toHaveBeenCalled()
  })

  it('does not wait for outline cleanup and releases the lock on insert timeout', async () => {
    vi.useFakeTimers()
    const f = fixture('full-access')
    f.guest.executeJavaScriptInIsolatedWorld.mockResolvedValueOnce({ __oxeOk: true, value: { x: 1, y: 1, label: 'Search' } })
      .mockImplementationOnce(() => new Promise(() => {}))
    const start = Date.now()
    expect((await f.run('hover')).isError).not.toBe(true)
    expect(Date.now()).toBe(start)
    f.guest.insertText.mockImplementationOnce(() => new Promise(() => {}))
    const pending = f.run('fill', { text: 'fixture' })
    await vi.advanceTimersByTimeAsync(8000)
    expect((await pending).isError).toBe(true)
    expect((await f.run('status')).isError).not.toBe(true)
    expect(f.guest.insertText).toHaveBeenCalledOnce()
  })

  it('keeps a single redaction pass and fallback within the capture deadline', async () => {
    vi.useFakeTimers()
    const f = fixture('full-access')
    const viewport = { x: 0, y: 0, width: 800, height: 600 }
    f.guest.executeJavaScriptInIsolatedWorld
      .mockResolvedValueOnce({ __oxeOk: true, value: { ...viewport, redactionCount: 1 } })
      .mockResolvedValueOnce(viewport)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(viewport)
    let started!: () => void
    const capturing = new Promise<void>(resolve => { started = resolve })
    mocks.capture.mockImplementation(() => {
      started()
      return new Promise(() => {})
    })
    f.guest.capturePage.mockImplementation(() => new Promise(() => {}))
    const capture = findTool('oxespace_capture_web_preview')!
    const pending = expect(capture.handler({}, f.ctx)).rejects.toThrow('timed out')
    // The capture store is lazy-loaded. Start the simulated stall after CDP is actually called.
    await capturing
    await vi.advanceTimersByTimeAsync(9000)
    await pending
    expect(mocks.capture).toHaveBeenCalledOnce()
    expect(f.guest.capturePage).toHaveBeenCalledOnce()
    expect(mocks.release).toHaveBeenCalledOnce()
    expect(f.guest.executeJavaScriptInIsolatedWorld.mock.calls.at(-1)?.[1][0].code).toContain('data-oxe-capture')
  })

  it('rebuilds masks when the permissions strip resizes the guest before capture', async () => {
    const f = fixture('full-access')
    const original = {x:0,y:0,width:800,height:600}
    const resized = {...original,height:560}
    const mask = (rect:typeof original) => ({__oxeOk:true,value:{...rect,redactionCount:1}})
    f.guest.executeJavaScriptInIsolatedWorld
      .mockResolvedValueOnce(mask(original)).mockResolvedValueOnce(original)
      .mockResolvedValueOnce(true).mockResolvedValueOnce(resized)
      .mockResolvedValueOnce(mask(resized)).mockResolvedValueOnce(resized)
      .mockResolvedValueOnce(true).mockResolvedValueOnce(resized)
      .mockResolvedValueOnce(resized)
    mocks.capture.mockResolvedValue({data:'AA=='})
    const shot = await new PreviewAutomation().capture('workspace',{mode:'viewport'},()=>{})
    expect(shot).toMatchObject({height:560,redactionCount:1})
    expect(mocks.capture).toHaveBeenCalledTimes(1)
    expect(mocks.capture).toHaveBeenCalledWith(expect.objectContaining({clip:{...resized,scale:1}}))
  })

  it.each(['resize', 'scroll', 'unstable'] as const)('discards pixels on a mid-capture %s', async change => {
    const f = fixture('full-access')
    const viewport = { x:0, y:0, width:800, height:600 }
    const execute = f.guest.executeJavaScriptInIsolatedWorld
    const frame = (height: number, after: typeof viewport) => {
      const rect = { ...viewport, height }
      execute.mockResolvedValueOnce({ __oxeOk:true, value:{ ...rect, redactionCount:1 } })
        .mockResolvedValueOnce(rect).mockResolvedValueOnce(true)
        .mockResolvedValueOnce(rect).mockResolvedValueOnce(after)
    }
    frame(600, change === 'scroll' ? {...viewport,y:20} : {...viewport,height:560})
    if (change === 'resize') frame(560,{...viewport,height:560})
    if (change === 'unstable') {
      frame(560,viewport)
      frame(600,{...viewport,height:560})
    }
    mocks.capture.mockResolvedValueOnce({data:'AQ=='}).mockResolvedValue({data:'Ag=='})
    const shot = new PreviewAutomation().capture('workspace',{mode:'viewport'},()=>{})
    if (change === 'resize') {
      await expect(shot).resolves.toMatchObject({ height:560, redactionCount:1, png:Buffer.from([2]) })
      expect(mocks.capture).toHaveBeenLastCalledWith(expect.objectContaining({clip:{...viewport,height:560,scale:1}}))
    } else {
      await expect(shot).rejects.toThrow('Preview changed during capture')
    }
    expect(mocks.capture).toHaveBeenCalledTimes(change === 'scroll' ? 1 : change === 'resize' ? 2 : 3)
    expect(mocks.release).toHaveBeenCalledOnce()
  })

  it('refuses a blocked capture before reading the page or requesting pixels', async () => {
    const f = fixture('full-access', 'full-access', remote)
    mocks.policy.mockReturnValue('deny')
    await expect(findTool('oxespace_capture_web_preview')!.handler({}, f.ctx)).rejects.toThrow('blocked')
    expect(f.guest.executeJavaScriptInIsolatedWorld).not.toHaveBeenCalled()
    expect(mocks.capture).not.toHaveBeenCalled()
  })

  it('does not dispatch if the selected site changes during element resolution', async () => {
    const f = fixture('full-access')
    f.guest.executeJavaScriptInIsolatedWorld.mockImplementationOnce(async () => {
      f.guest.getURL = () => remote
      return { __oxeOk: true, value: { x: 1, y: 1, label: 'Search' } }
    })
    expect((await f.run('hover')).isError).toBe(true)
    expect(f.guest.sendInputEvent).not.toHaveBeenCalled()
  })

  it('preserves End during a pending answer and always confirms uploads and external targets', async () => {
    const grants = new PreviewGrants()
    const ask = vi.fn(async () => false)
    const request = { previewSessionId: 's', url: local, routineFullAccess: true, ask }
    const pending = grants.authorize({ ...request, action: 'fill', routineFullAccess: false, ask: async () => true })
    grants.revoke('s')
    expect(await pending).toBe(false)
    expect(await grants.authorize({ ...request, action: 'hover' })).toBe(false)
    expect(await grants.authorize({ ...request, action: 'uploadFile' })).toBe(false)
    expect(await grants.authorize({ ...request, action: 'navigate', target: remote })).toBe(false)
    expect(await grants.authorize({ ...request, action: 'fill', url: 'file:///tmp/a' })).toBe(false)
    expect(ask).toHaveBeenCalledTimes(3)
  })
})
