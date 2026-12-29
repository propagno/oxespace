import { describe, expect, test, vi } from 'vitest'
import { ExecutionRegistry } from '../electron/main/services/execution-registry'
import { findTool } from '../electron/main/mcp-internal/tool-registry'
import { WebPreviewBus } from '../electron/main/mcp-internal/web-preview-bus'
import type { ToolContext } from '../electron/main/mcp-internal/tool-registry'
import { AgentActions } from '../electron/main/services/agent-actions/agent-actions'
import { ApprovalBroker, type ApprovalDecision, type ApprovalPrompter, type ApprovalRequest } from '../electron/main/services/agent-actions/approval-broker'

function context(owner: {kind:'pane'|'thread';id:string}, workspaceId: string, panePresent: boolean, access?: 'full-access') {
  const executions = new ExecutionRegistry()
  const env = executions.register({ owner, workspaceId, cwd: process.cwd(), access })
  const emitPreview = vi.fn()
  const ctx = {
    executions, executionId:env.OXESPACE_EXECUTION_ID, executionToken:env.OXESPACE_EXECUTION_TOKEN,
    workspaceId, workspaceServ:{ get:() => panePresent ? { id:workspaceId, panes:[{id:owner.id}] } : undefined },
    webPreview:{emitPreview}
  } as unknown as ToolContext
  return { ctx, emitPreview, executions }
}

describe('Web Preview MCP execution scope', () => {
  const openPreview = (ctx: ToolContext) => findTool('oxespace_open_web_preview')!.handler({url:'http://localhost:5173'},ctx)
  test.each(['timeout', 'abort'])('a stalled load probe stops on %s without accepting a late reply', async reason => {
    vi.useFakeTimers()
    try {
      const controller = new AbortController()
      let finish!: (state: 'loaded') => void
      const probe = vi.fn(() => new Promise<'loaded'>(resolve => { finish = resolve }))
      const bus = new WebPreviewBus(probe)
      const result = bus.confirmLoad('thread:t', 'http://localhost:5173/', 200, controller.signal)
      if (reason === 'abort') controller.abort()
      await vi.advanceTimersByTimeAsync(reason === 'abort' ? 1 : 200)
      const state = await Promise.race([result, Promise.resolve('pending')])
      finish('loaded')
      expect(state).toBe('timeout')
      expect(await result).toBe('timeout')
      expect(probe).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })

  test.each(['abort', 'end'])('no inspection or success after %s while confirming navigation', async reason => {
    const owner = { kind: 'thread', id: 'waiting' } as const
    const { ctx, executions, emitPreview } = context(owner, 'thread:project-a', false)
    const controller = new AbortController()
    ctx.signal = controller.signal
    const documentation = vi.fn()
    ctx.documentation = documentation
    ctx.webPreview.confirmLoad = async () => {
      if (reason === 'abort') controller.abort()
      else executions.endOwner(owner)
      return 'loaded'
    }
    await expect(findTool('oxespace_open_web_preview')!.handler({ url: 'http://localhost:5173', inspect: true }, ctx)).rejects.toThrow()
    expect(emitPreview).toHaveBeenCalledOnce()
    expect(documentation).not.toHaveBeenCalled()
  })

  test('an aborted polling wait clears the scheduled retry', async () => {
    vi.useFakeTimers()
    try {
      const controller = new AbortController()
      const probe = vi.fn(() => 'loading' as const)
      const result = new WebPreviewBus(probe).confirmLoad('thread:t', 'http://localhost:5173/', 8000, controller.signal)
      await vi.advanceTimersByTimeAsync(10)
      controller.abort()
      await vi.advanceTimersByTimeAsync(8000)
      expect(await result).toBe('timeout')
      expect(probe).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    } finally { vi.useRealTimers() }
  })
  test('a Thread opens its own preview without a Code workspace', async () => {
    const {ctx,emitPreview} = context({kind:'thread',id:'thread-a'},'thread:project-a',false)
    const result = await openPreview(ctx)
    expect(result.isError).not.toBe(true)
    expect(emitPreview).toHaveBeenCalledWith(expect.objectContaining({workspaceId:'thread:project-a',threadId:'thread-a'}))
  })

  test('project discovery never probes ports or arbitrarily chooses between two servers',async()=>{
    const {ctx,emitPreview}=context({kind:'thread',id:'t'},'thread:project-a',false)
    ctx.workspaceServ.list=()=>[]
    const launchJson=JSON.stringify({configurations:[{name:'a',url:'http://localhost:4100'},{name:'b',url:'http://localhost:4101'}]})
    ctx.fileSystem={readFile:async()=>({content:launchJson})} as never
    const result=await findTool('oxespace_open_web_preview')!.handler({url:'project'},ctx)
    expect(JSON.stringify(result)).toContain('4101')
    expect(emitPreview).not.toHaveBeenCalled()
  })

  const project = (ctx: ToolContext) => findTool('oxespace_open_web_preview')!.handler({url:'project'},ctx)
  test('two conversations keep their own page when the project has two ports, without returning its private route', async () => {
    const launchJson = JSON.stringify({configurations:[{name:'one',url:'http://localhost:4100'},{name:'two',url:'http://localhost:4101'}]})
    const background = {list:vi.fn()}
    await Promise.all(['a','b'].map(async (id,index) => {
      const {ctx,emitPreview} = context({kind:'thread',id},'thread:project',false)
      ctx.workspaceServ.list = () => []
      ctx.fileSystem = {readFile:async()=>({content:launchJson})} as never
      ctx.background = background as never
      ctx.webPreview.projectTab = async (workspace,owner) => {
        expect([workspace,owner.kind,owner.id]).toEqual(['thread:project','thread',id])
        return {state:'active',href:'http://localhost:410'+index+'/private?secret=1'}
      }
      const response = JSON.stringify(await project(ctx))
      expect(response).toContain('reused')
      expect(response).not.toMatch(/secret|private/)
      expect(emitPreview).not.toHaveBeenCalled()
    }))
    expect(background.list).not.toHaveBeenCalled()
  })

  test('a Chat reuses only its own authorized dev server tab on a dynamic port', async () => {
    const {ctx, emitPreview}=context({kind:'thread',id:'a'},'thread:project',false)
    ctx.workspaceServ.list=()=>[]
    ctx.fileSystem={readFile:async()=>({content:JSON.stringify({scripts:{dev:'vite'}})})} as never
    for (const [href, fromDevServer, reusable] of [
      ['http://localhost:5941/private?secret=1',true,true],
      ['http://localhost:5941/private?secret=1',false,false],
      ['https://example.org/private?secret=1',true,false]
    ] as const) {
      ctx.webPreview.projectTab=async()=>({state:'active',href,fromDevServer})
      const reply=JSON.stringify(await project(ctx))
      expect(reply.includes('reused')).toBe(reusable)
      expect(reply).not.toMatch(/secret|private/)
    }
    expect(emitPreview).not.toHaveBeenCalled()
  })

  test('Code uses the actual local server port from a matching live job only',async()=>{
    const {ctx,emitPreview} = context({kind:'pane',id:'p'},'ws',true)
    ctx.workspaceServ.get = () => ({id:'ws',rootPath:process.cwd(),panes:[{id:'p'}]}) as never
    ctx.fileSystem = {readFile:async()=>({content:JSON.stringify({scripts:{dev:'vite'}})})} as never
    const job = {id:'job',workspaceId:'ws',cwd:process.cwd(),command:'npm run dev',label:'dev server: dev',status:'running'}
    const getOutput = vi.fn((jobId:string)=>({jobId,lines:['Local: http://localhost:5199/private?value=1']}))
    ctx.background = {list:()=>[{...job,workspaceId:'other'},{...job,cwd:process.cwd()+'/other'},
      {...job,status:'exited'},{...job,command:'other'},job],getOutput} as never
    await project(ctx)
    expect(getOutput).toHaveBeenCalledTimes(1)
    expect(emitPreview).toHaveBeenCalledWith(expect.objectContaining({url:'http://localhost:5199/'}))
    emitPreview.mockClear()
    getOutput.mockReturnValue({jobId:'job',lines:['Local: https://example.org/']})
    expect(JSON.stringify(await project(ctx))).toContain('Start the project')
    expect(emitPreview).not.toHaveBeenCalled()
  })

  test.each([['pnpm-lock.yaml','pnpm'],['yarn.lock','yarn'],['bun.lock','bun']])('Code matches %s and asks on conflicting live ports', async (lock, manager) => {
    const {ctx, emitPreview} = context({ kind: 'pane', id: 'p' }, 'ws', true)
    const rootPath = process.cwd()
    ctx.workspaceServ.get = () => ({id:'ws',rootPath,panes:[{id:'p'}]}) as never
    const listTree = vi.fn(async () => [{ name: lock, type: 'file' }])
    ctx.fileSystem = {listTree, readFile:async()=>({content:JSON.stringify({scripts:{dev:'vite'}})})} as never
    const job = {id:'one',workspaceId:'ws',cwd:rootPath,command:manager+' run dev',label:'dev server: dev',status:'running'}
    const jobs = [job, {...job, id:'stale', command:'npm run dev'}]
    const getOutput = vi.fn((jobId: string) => ({jobId, lines:['Local: http://localhost:' + (jobId === 'one' ? '5123' : '5124')]}))
    ctx.background = {list:()=>jobs, getOutput} as never
    await project(ctx)
    expect(listTree).toHaveBeenCalledWith({ workspaceId:'ws', rootPath })
    expect(getOutput).toHaveBeenCalledExactlyOnceWith('one')
    expect(emitPreview).toHaveBeenCalledWith(expect.objectContaining({url:'http://localhost:5123/'}))
    emitPreview.mockClear()
    jobs.push({...job, id:'two'})
    const choices = JSON.stringify(await project(ctx))
    expect(choices).toContain('5123')
    expect(choices).toContain('5124')
    expect(emitPreview).not.toHaveBeenCalled()
  })

  test('pause and revocation while resolving a project never trigger navigation',async()=>{
    const owner = {kind:'thread',id:'t'} as const
    const {ctx,executions,emitPreview} = context(owner,'thread:project',false)
    ctx.workspaceServ.list = () => []
    ctx.fileSystem = {readFile:async()=>({content:JSON.stringify({configurations:[{name:'one',url:'http://localhost:4100'}]})})} as never
    ctx.webPreview.projectTab = async () => ({state:'blocked'})
    expect(JSON.stringify(await project(ctx))).toContain('pause')
    ctx.webPreview.projectTab = async () => { executions.endOwner(owner); return {state:'closed'} }
    await expect(project(ctx)).rejects.toThrow()
    expect(emitPreview).not.toHaveBeenCalled()
  })

  test('a Code pane must still exist and an ended execution cannot open a preview', async () => {
    const missing = context({kind:'pane',id:'pane-a'},'workspace-a',false)
    await expect(openPreview(missing.ctx)).rejects.toThrow('no longer available')
    const live = context({kind:'pane',id:'pane-a'},'workspace-a',true)
    await openPreview(live.ctx)
    expect(live.emitPreview).toHaveBeenCalledWith(expect.objectContaining({workspaceId:'workspace-a',threadId:undefined}))
    live.executions.endOwner({kind:'pane',id:'pane-a'})
    await expect(openPreview(live.ctx)).rejects.toThrow('live OXESpace terminal')
  })

  test('an incomplete navigation receipt explains the required fields without executing or echoing input', async () => {
    const { ctx } = context({kind:'thread',id:'thread-a'},'thread:project-a',false)
    const run = vi.fn()
    ctx.documentation = async () => ({preview:{run}}) as never
    const result = await findTool('oxespace_preview_interact')!.handler({
      action:'navigate', url:'https://example.com/private', targetToken:'private-value'
    }, ctx)
    const body = JSON.parse((result.content[0] as { text: string }).text)
    expect(result.isError).toBe(true)
    expect(body.error.code).toBe('PREVIEW_ACTION_FAILED')
    expect(body.error.next).toMatch(/inspect.*expectedUrl.*targetToken.*operationId/)
    expect(JSON.stringify(body)).not.toContain('private')
    const read = await findTool('oxespace_preview_interact')!.handler({ action: 'status', operationId: 'test' }, ctx)
    expect(JSON.parse((read.content[0] as { text: string }).text).error.next).toMatch(/^Omit .*operationId/)
    expect(run).not.toHaveBeenCalled()
  })

  test('a Thread browser action uses its live owner without requiring a Code pane', async () => {
    const {ctx} = context({kind:'thread',id:'thread-a'},'thread:project-a',false)
    const run = vi.fn().mockResolvedValue({sessionId:'browser-session'})
    ctx.documentation = async () => ({preview:{run}}) as never
    const result = await findTool('oxespace_preview_interact')!.handler({action:'status'},ctx)
    expect(result.isError).not.toBe(true)
    expect(run).toHaveBeenCalledWith('thread:project-a',{action:'status'},expect.any(Function),{kind:'thread',id:'thread-a'})
  })
})

describe('Web Preview URL level (B15)', () => {
  /** A broker whose person answers when the test says so; the call waits 10 ms before reporting pending. */
  function approvals() {
    const asked: ApprovalRequest[] = []
    let answer: (decision: ApprovalDecision) => void = () => undefined
    const prompter: ApprovalPrompter = { ask: request => { asked.push(request); return new Promise(resolve => { answer = resolve }) } }
    return { asked, answer: (decision: ApprovalDecision) => answer(decision), actions: new AgentActions({ broker: new ApprovalBroker(prompter, Date.now, 10) }) }
  }
  const open = (ctx: ToolContext, url: string) => findTool('oxespace_open_web_preview')!.handler({ url }, ctx)
  const reply = (result: Awaited<ReturnType<typeof open>>) => JSON.parse((result.content[0] as { text: string }).text) as { code?: string }

  test('a late approval leaves a bounded page wait and dispatches only once', async () => {
    const { ctx, emitPreview } = context({ kind: 'thread', id: 'thread-a' }, 'thread:project-a', false)
    const clock = vi.spyOn(Date, 'now')
    const start = Date.now()
    try {
      ctx.agentActions = new AgentActions({ broker: new ApprovalBroker({ ask: async () => {
        clock.mockReturnValue(start + 12_000)
        return 'allow-once' as const
      } }) })
      const probe = vi.fn(async () => 'loaded' as const)
      ctx.webPreview.confirmLoad = probe
      const result = await open(ctx, 'https://example.com')
      expect(result.isError).not.toBe(true)
      expect(emitPreview.mock.calls.filter(([e]) => !e.permission)).toHaveLength(1)
      expect(probe).toHaveBeenCalledWith('thread:thread-a', 'https://example.com/', 8000)
    } finally { clock.mockRestore() }
  })

  test('a live Full Access execution opens allowed external sites without approval', async () => {
    const {ctx,emitPreview} = context({kind:'thread',id:'thread-a'},'thread:project-a',false,'full-access')
    const broker = approvals()
    ctx.agentActions = broker.actions
    ctx.webPreview.confirmLoad = async () => 'loaded'
    ctx.webPreview.projectTab = async () => ({state:'blocked'})
    expect(reply(await open(ctx,'https://example.org'))).toMatchObject({opened:false})
    expect(emitPreview).not.toHaveBeenCalled()
    ctx.webPreview.projectTab = async () => ({state:'active',href:'https://example.org/',external:true})
    expect((await open(ctx,'https://example.org')).isError).not.toBe(true)
    expect(broker.asked).toHaveLength(0)
    expect(emitPreview).toHaveBeenCalledOnce()
  })

  test('rechecks the project ceiling before dispatching an automatic external navigation', async () => {
    const {ctx,emitPreview} = context({kind:'thread',id:'thread-a'},'thread:project-a',false,'full-access')
    ctx.agentActions = approvals().actions
    let probes = 0
    ctx.webPreview.projectTab = async () => {
      if (++probes === 2) Object.assign(ctx.workspaceServ, {
        list: () => [{rootPath: process.cwd(), accessCeiling: 'workspace-write'}]
      })
      return {state:'active',href:'https://example.org/',external:true}
    }
    await expect(open(ctx,'https://example.org')).rejects.toThrow('Preview authorization changed')
    expect(emitPreview).not.toHaveBeenCalled()
  })

  test('an external page raises an approval request and nothing opens until it is approved', async () => {
    const { ctx, emitPreview } = context({ kind: 'thread', id: 'thread-a' }, 'thread:project-a', false)
    const broker = approvals()
    ctx.agentActions = broker.actions
    const first = await open(ctx, 'https://example.com')
    expect(first.isError).toBe(true)
    expect(reply(first).code).toBe('approval-pending')
    expect(broker.asked).toHaveLength(1)
    expect(broker.asked[0]).toMatchObject({ tool: 'oxespace_open_web_preview.call', text: 'Open in the Web Preview:\nhttps://example.com/' })
    expect(emitPreview).not.toHaveBeenCalled()
    broker.answer('allow-once')
    await new Promise(resolve => setTimeout(resolve, 0))
    const second = await open(ctx, 'https://example.com')
    expect(second.isError).not.toBe(true)
    expect(emitPreview).toHaveBeenCalledTimes(1)
    expect(emitPreview).toHaveBeenCalledWith(expect.objectContaining({ url: 'https://example.com/', threadId: 'thread-a' }))
    // The grant was for that call: another external page asks again.
    expect(reply(await open(ctx, 'https://example.org')).code).toBe('approval-pending')
    expect(emitPreview).toHaveBeenCalledTimes(1)
  })

  test('a declined page never opens', async () => {
    const { ctx, emitPreview } = context({ kind: 'thread', id: 'thread-a' }, 'thread:project-a', false)
    const broker = approvals()
    ctx.agentActions = broker.actions
    await open(ctx, 'https://evil.example/login')
    expect(broker.asked[0]?.notes).toContainEqual(expect.objectContaining({ code: 'approvals.note.preview.notLocal' }))
    broker.answer('deny')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(reply(await open(ctx, 'https://evil.example/login')).code).toBe('denied')
    expect(emitPreview).not.toHaveBeenCalled()
  })

  test('localhost opens directly, without asking', async () => {
    const { ctx, emitPreview } = context({ kind: 'thread', id: 'thread-a' }, 'thread:project-a', false)
    const broker = approvals()
    ctx.agentActions = broker.actions
    for (const url of ['http://localhost:5173', 'http://127.0.0.1:4178/x', 'http://[::1]:3000', 'http://app.localhost:8080']) expect((await open(ctx, url)).isError, url).not.toBe(true)
    expect(broker.asked).toHaveLength(0)
    expect(emitPreview).toHaveBeenCalledTimes(4)
  })

  test.each(['http://localhost.evil.com', 'http://[::ffff:7f00:1]', 'http://2130706433', 'http://0177.0.0.1', 'http://LOCALHOST:5173'])('%s is treated as external', async url => {
    const { ctx, emitPreview } = context({ kind: 'thread', id: 'thread-a' }, 'thread:project-a', false)
    const broker = approvals()
    ctx.agentActions = broker.actions
    expect(reply(await open(ctx, url)).code).toBe('approval-pending')
    expect(broker.asked).toHaveLength(1)
    expect(emitPreview).not.toHaveBeenCalled()
  })

  test.each(['http://localhost@evil.example/', 'http://user:pass@localhost:3000', 'http://127.0.0.1@evil.com'])('%s carries credentials: refused, never shown in an approval', async url => {
    const { ctx, emitPreview } = context({ kind: 'thread', id: 'thread-a' }, 'thread:project-a', false)
    const broker = approvals()
    ctx.agentActions = broker.actions
    const result = await open(ctx, url)
    expect(result.isError).toBe(true)
    // The reply never echoes the URL, so neither the user name nor the password reaches the agent's transcript again.
    expect(JSON.stringify(result)).not.toContain(url)
    expect(JSON.stringify(result)).not.toContain('@')
    expect(JSON.stringify(result)).not.toContain('user:pass')
    expect(broker.asked).toHaveLength(0)
    expect(emitPreview).not.toHaveBeenCalled()
  })

  test.each(['file:///etc/passwd', 'file:///C:/Users/me/report.html', 'javascript:alert(1)', 'data:text/html,<b>x</b>', 'blob:http://localhost/1', 'about:blank', 'chrome://settings', 'devtools://devtools', 'mailto:a@b.c', 'oxespace://x'])('%s is refused without asking', async url => {
    const { ctx, emitPreview } = context({ kind: 'thread', id: 'thread-a' }, 'thread:project-a', false)
    const broker = approvals()
    ctx.agentActions = broker.actions
    const result = await open(ctx, url)
    expect(result.isError).toBe(true)
    expect(broker.asked).toHaveLength(0)
    expect(emitPreview).not.toHaveBeenCalled()
  })
})
