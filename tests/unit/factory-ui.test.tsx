import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { FactoryApi, FactoryChanged, FactorySnapshot } from '../../shared/types/factory'
import { factoryFixtures as f } from '../fixtures/factory'
import { changeLanguage } from '../../src/i18n'
import FactorySurface from '../../src/components/Factory/FactorySurface'
import { FactoryActivity } from '../../src/components/Factory/FactoryActivity'
import { FactoryActions, prepare } from '../../src/components/Factory/FactoryActions'
import { watchRuns } from '../../src/components/Factory/client'

beforeEach(async () => { await changeLanguage('en') })
afterEach(cleanup)

function setup(run: FactorySnapshot) {
  const off = vi.fn()
  const api: FactoryApi = {
    list: async () => ({ items:[run] }), get: async () => run,
    events: async () => ({ items:[] }), onChanged: () => off,
    command: vi.fn().mockRejectedValue(Error())
  }
  return { api, off }
}

it.each(Object.entries(f))('opens %s only from the supplied workspace', async (_,run) => {
  const { api, off } = setup(run)
  const get = vi.spyOn(api,'get')
  const view = render(<FactorySurface initial="test" api={api} close={vi.fn()}/>)
  fireEvent.click(await screen.findByText(run.state === 'proposed' ? 'Review plan' : 'Track'))
  await screen.findByRole('heading',{name:run.title})
  expect(get).toHaveBeenCalledWith({workspaceId:'test',runId:run.runId})
  if (run === f.failedGate) {
    fireEvent.click(screen.getByText('3/4'))
    expect(screen.getByText(/proof-architecture/)).toBeTruthy()
  }
  if (run === f.ciPending || run === f.unknown) expect(screen.queryByText(/Merged/)).toBeNull()
  if (run === f.merged) expect(screen.getByText('ddddddddd')).toBeTruthy()
  view.unmount()
  expect(off).toHaveBeenCalledTimes(2)
})

it('preserves responsibility by run when the queue switches between identical titles', async () => {
  const a = structuredClone(f.proposed)
  a.allowedActions = [{ action:'revise', targetId:a.runId, available:true, confirmationRequired:true }]
  const b = { ...a, runId:'second' }
  const { api } = setup(a)
  api.list = async () => ({items:[a,b]})
  api.get = async ({runId}) => runId === a.runId ? a : b
  render(<FactorySurface api={api} initial="test" initialRun={a.runId} close={vi.fn()}/>)
  const field = async () => (await screen.findAllByDisplayValue('author')).find(element => element.tagName === 'INPUT')!
  fireEvent.change(await field(), {target:{ value:'local edit' }})
  const switchTo = async (id:string) => {
    fireEvent.click(screen.getByRole('button', { name:/run queue/i }))
    fireEvent.click(await screen.findByRole('button', { name:new RegExp('Review plan.*' + id + '$') }))
    await screen.findByRole('heading', { name:a.title })
  }
  await switchTo(b.runId)
  expect(screen.queryByDisplayValue('local edit')).toBeNull()
  await switchTo(a.runId)
  expect(await screen.findByDisplayValue('local edit')).toBeTruthy()
  expect(api.command).not.toHaveBeenCalled()
})

it('advances through issues even when details were dismissed', async () => {
  const { api } = setup(f.failedGate)
  render(<FactorySurface api={api} initial="test" initialRun={f.failedGate.runId} close={vi.fn()}/>)
  for (const id of ['architecture','local','architecture']) {
    fireEvent.click(await screen.findByRole('button', {name:/Next issue/}))
    expect(document.querySelector('[data-node][aria-pressed=true]')?.getAttribute('data-node')).toBe(id)
    fireEvent.keyDown(document.activeElement ?? document.body, {key:'Escape'})
    expect(document.querySelector('[data-node][aria-pressed=true]')).toBeNull()
  }
})

it('reconciles a gap during initial read and discards old and foreign changes', async () => {
  const { api, off } = setup(f.proposed)
  let notify!: (event:FactoryChanged) => void
  api.onChanged = cb => { notify = cb; return off }
  const get = vi.spyOn(api,'get').mockImplementationOnce(async () => {
    notify({ ...f.proposed, revision:17 })
    return f.proposed
  }).mockResolvedValue({ ...f.proposed,revision:17 })
  const publish = vi.fn()
  const stop = watchRuns(api,'test','proposal',publish,vi.fn())
  await waitFor(() => expect(publish).toHaveBeenCalledTimes(1))
  expect(publish.mock.calls[0][0][0].revision).toBe(17)
  notify(f.proposed)
  notify({ ...f.proposed,workspaceId:'foreign',revision:18 })
  expect(get).toHaveBeenCalledTimes(2)
  stop()
  expect(off).toHaveBeenCalledOnce()
})

it('ignores a late read after leaving a workspace', async () => {
  const { api } = setup(f.proposed)
  const publish = vi.fn()
  watchRuns(api,'test','proposal',publish,vi.fn())()
  await act(async () => {})
  expect(publish).not.toHaveBeenCalled()
})

it('binds correction to current proof and respects revocation', () => {
  const run = f.failedGate
  const action = run.allowedActions[0]
  expect(prepare(run,action)).toMatchObject({nodeId:'architecture',evidenceId:'proof-architecture',candidateSha:run.candidateSha})
  expect(prepare(run,{ ...action,available:false })).toBeUndefined()
  expect(prepare({ ...run,candidateSha:'stale' },action)).toBeUndefined()
})

it('locks duplicate requests and reuses the key on timeout', async () => {
  const run = f.proposed
  const { api } = setup(run)
  render(<FactoryActions api={api} run={run} reload={vi.fn()} saved={vi.fn()} dirty={false}/>)
  const button = screen.getByText('Request approval')
  fireEvent.click(button)
  fireEvent.click(button)
  expect(api.command).toHaveBeenCalledOnce()
  fireEvent.click(await screen.findByText('Retry'))
  await waitFor(() => expect(api.command).toHaveBeenCalledTimes(2))
  const calls = vi.mocked(api.command).mock.calls
  expect(calls[1]).toEqual(calls[0])
})

it('paginates 1000 events without duplicate cursors', async () => {
  const run = f.proposed
  const { api } = setup(run)
  api.events = async ({cursor}) => {
    const start = Number(cursor ?? 0)
    const items = Array.from({length:50},(_,i) => ({
      ...run, at:run.lastEventAt, operationId:'operation', cursor:String(start+i), kind:'test', origin:'main' as const, summary:'event-'+(start+i)
    }))
    return { items:[...items,items[0]],nextCursor:start<950 ? String(start+50) : undefined }
  }
  const view = render(<FactoryActivity api={api} run={run}/>)
  await screen.findByText('More events')
  for (let i=0;i<19;i++) await act(async () => { fireEvent.click(view.container.querySelector('button')!) })
  expect(view.container.querySelectorAll('p')).toHaveLength(1000)
},30000)

it('provides a safe fallback without the service', () => {
  render(<FactorySurface initial="test" close={vi.fn()}/>)
  expect(screen.getByText(/Factory unavailable/)).toBeTruthy()
})

it('recovers a list error, then renders an empty workspace', async () => {
  const { api } = setup(f.proposed)
  api.list = vi.fn().mockRejectedValueOnce(Error()).mockResolvedValue({items:[]})
  render(<FactorySurface api={api} initial="test" close={vi.fn()}/>)
  fireEvent.click(await screen.findByText('Retry'))
  expect(await screen.findByText(/No runs/)).toBeTruthy()
})

it('coalesces a burst of one hundred revisions without painting intermediate snapshots', async () => {
  const run = structuredClone(f.ciPending)
  const {api} = setup(run)
  let notify!: (change:FactoryChanged)=>void
  api.onChanged = cb => { notify = cb; return vi.fn() }
  const publish = vi.fn()
  const get = vi.spyOn(api,'get').mockImplementation(async ()=>structuredClone(run))
  const fail = vi.fn()
  const stop = watchRuns(api,run.workspaceId,run.runId,publish,fail)
  try {
    await waitFor(()=>expect(publish).toHaveBeenCalledTimes(1))
    for(let i=0;i<100;i++) {
      run.revision++
      notify(run)
    }
    await waitFor(()=>expect(publish).toHaveBeenCalledTimes(2))
    expect(publish).toHaveBeenLastCalledWith([run])
    expect(get).toHaveBeenCalledTimes(2)
    expect(fail).not.toHaveBeenCalled()
  } finally { stop() }
})

it('announces the gate and restores the evidence shortcut after Escape', async () => {
  const {api} = setup(f.failedGate)
  render(<FactorySurface api={api} initial="test" initialRun={f.failedGate.runId} close={vi.fn()}/>)
  const action = await screen.findByRole('button',{name:'View evidence'})
  expect(screen.getByRole('button',{name:/Local gate · 3\/4.*Control · architecture/})).toBeTruthy()
  action.focus()
  fireEvent.click(action)
  const back = screen.getByRole('button',{name:'Back to overview'})
  expect(document.activeElement).toBe(back)
  fireEvent.keyDown(back,{key:'Escape'})
  await waitFor(()=>expect(document.activeElement).toBe(screen.getByRole('button',{name:'View evidence'})))
})

it('keeps cancellation secondary even when the service returns it first', () => {
  const run = structuredClone(f.approvalPending)
  run.allowedActions.unshift({ action:'cancel',targetId:run.runId,available:true,confirmationRequired:true })
  const {api} = setup(run)
  render(<FactoryActions run={run} api={api} dirty={false} saved={vi.fn()} reload={vi.fn()}/>)
  expect(screen.getByRole('button',{name:'Approve plan'})).toBeTruthy()
  expect(screen.queryByRole('button',{name:'Cancel'})).toBeNull()
  expect(screen.getByRole('button',{name:'More run actions'})).toBeTruthy()
  expect(api.command).not.toHaveBeenCalled()
})

it.each(['npm-test', 'git-diff'] as const)('explains the scope of %s before approving the plan', async check => {
  const run = structuredClone(f.proposed)
  run.nodes.find(n => n.id === 'reconnect')!.check = check
  const { api } = setup(run)
  const view = render(<FactorySurface api={api} initial={run.workspaceId} initialRun={run.runId} close={vi.fn()}/>)
  fireEvent.click(await screen.findByRole('button', { name: 'Flow' }))
  const node = document.querySelector('[data-node="reconnect"]')!
  fireEvent.click(node)
  const text = check === 'git-diff' ? /does not run application tests/ : /npm test runs/
  expect(await screen.findByText(text)).toBeTruthy()
  expect(api.command).not.toHaveBeenCalled()
  view.unmount()
})

it('opens only failed requirements from the gate and preserves selection across queue inspection', async () => {
  const run = structuredClone(f.failedGate)
  run.nodes.find(n => n.id==='security')!.state='failed'
  run.gates[0].approved=2
  const {api} = setup(run)
  render(<FactorySurface api={api} initial={run.workspaceId} initialRun={run.runId} close={vi.fn()}/>)
  fireEvent.click(await screen.findByText('2/4'))
  expect(await screen.findByText('Show all requirements')).toBeTruthy()
  expect(screen.queryByText('Evidence · proof-reconnect')).toBeNull()
  expect(screen.getByText('Evidence · proof-security')).toBeTruthy()
  fireEvent.click(screen.getByText('Run queue'))
  fireEvent.click(await screen.findByText('Track'))
  expect(screen.getByText('Show all requirements')).toBeTruthy()
  fireEvent.click(screen.getByText('Show all requirements'))
  expect(screen.getByText('Evidence · proof-reconnect')).toBeTruthy()
})

it('requires a fresh decision after approval is revoked', async () => {
  const run = f.approvalPending
  const { api } = setup(run)
  const props = { api, reload:vi.fn(), saved:vi.fn(), dirty:false }
  const view = render(<FactoryActions {...props} run={run}/>)
  fireEvent.click(screen.getByText('Approve plan'))
  view.rerender(<FactoryActions {...props} run={{ ...run, revision:run.revision+1, allowedActions:[] }}/>)
  expect(await screen.findByText(/Plan changed/)).toBeTruthy()
  expect(api.command).not.toHaveBeenCalled()
})

it('only validates a profile edit explicitly and retains it after a conflicting revision', async () => {
  const run = structuredClone(f.proposed)
  run.allowedActions = [{action:'revise',targetId:run.runId,available:true,confirmationRequired:true}]
  run.roles[0].alternatives = ['alternate']
  delete run.roles[0].model
  const { api } = setup(run)
  let changed!: (change:FactoryChanged) => void
  api.onChanged = cb => { changed=cb; return vi.fn() }
  api.get = async () => structuredClone(run)
  render(<FactorySurface api={api} initial="test" initialRun={run.runId} close={vi.fn()}/>)
  expect(await screen.findByText(/Model unavailable/)).toBeTruthy()
  fireEvent.change(screen.getByLabelText(/Profile/),{target:{value:'alternate'}})
  run.revision++
  await act(async () => { changed(run) })
  expect(await screen.findByText(/Draft preserved/)).toBeTruthy()
  expect((screen.getByLabelText(/Profile/) as HTMLSelectElement).value).toBe('alternate')
  expect(api.command).not.toHaveBeenCalled()
})

it('switches projects without using a late result from the previous project', async () => {
  const { useWorkspaceStore } = await import('../../src/store/workspace.store')
  const previous = useWorkspaceStore.getState().workspaces
  useWorkspaceStore.setState({workspaces:[{id:'other',name:'Other'}] as typeof previous})
  try {
    const { api } = setup(f.proposed)
    let resolve!: (items:{items:FactorySnapshot[]}) => void
    api.list = ({workspaceId}) => workspaceId==='test' ? new Promise(done => {resolve=done}) : Promise.resolve({items:[]})
    render(<FactorySurface api={api} initial="test" close={vi.fn()}/>)
    expect(screen.getByText('Loading…')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Project'),{target:{value:'other'}})
    await screen.findByText(/No runs/)
    await act(async () => { resolve({items:[f.proposed]}) })
    expect(screen.queryByText(f.proposed.title)).toBeNull()
  } finally { cleanup(); useWorkspaceStore.setState({workspaces:previous}) }
})

it('keeps the same PR operation after an unknown result and never displays a merge', async () => {
  const run = structuredClone(f.ciPending)
  run.allowedActions = [{ action:'create_pr', targetId:run.runId, available:true, confirmationRequired:true }]
  const { api } = setup(run)
  api.command = vi.fn().mockResolvedValue({ ...run, status:'unknown', operationId:'pr-operation',summary:'Timeout' })
  render(<FactoryActions run={run} api={api} dirty={false} saved={vi.fn()} reload={vi.fn()}/>)
  fireEvent.click(screen.getByText('Open PR'))
  fireEvent.click(screen.getAllByRole('button',{name:'Open PR'}).at(-1)!)
  fireEvent.click(await screen.findByText('Retry'))
  await waitFor(() => expect(api.command).toHaveBeenCalledTimes(2))
  const calls = vi.mocked(api.command).mock.calls
  expect(calls[0]).toEqual(calls[1])
  expect(screen.queryByText(/Merged/)).toBeNull()
})

it('requires a Main binding for a short Windows checkout and coalesces concurrent lookups', async () => {
  const { FactoryEntry } = await import('../../src/components/Factory/FactoryEntry')
  const { useWorkspaceStore } = await import('../../src/store/workspace.store')
  const previous = useWorkspaceStore.getState().workspaces
  const { api } = setup(f.proposed)
  const get = vi.spyOn(api,'get')
  const rootPath = 'C:\\LongFolder\\demo'
  const projects = vi.fn(async () => [{rootPath, name:'Demo', workspaceId:'test',chatWorkspaceId:'thread:a',codeId:'test'}])
  const callbacks = new Set<(e:FactoryChanged)=>void>()
  api.onChanged = cb => { callbacks.add(cb); return () => callbacks.delete(cb) }
  api.projects = projects
  vi.stubGlobal('oxe',{ ...window.oxe, app:{platform:'win32'}, factory:api })
  try {
    useWorkspaceStore.setState({workspaces:[{id:'test',name:'Demo',rootPath:'C:\\LONGFO~1\\demo'}] as typeof previous})
    const view = render(<FactoryEntry workspaceId="thread:a" rootPath={rootPath} contextual/>)
    await act(async () => {
      callbacks.forEach(cb => cb({...f.proposed,workspaceId:'other'}))
      for (let i=0;i<10;i++) callbacks.forEach(cb => cb(f.proposed))
    })
    expect(await screen.findByText('Review plan')).toBeTruthy()
    expect(projects).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledTimes(1)
    expect(get).toHaveBeenCalledWith({workspaceId:'test',runId:'proposal'})
    view.unmount()
  } finally { cleanup(); useWorkspaceStore.setState({workspaces:previous}); vi.unstubAllGlobals() }
})

it('uses a Main notification to open the exact run without trusting chat text', async () => {
  const { FactoryEntry } = await import('../../src/components/Factory/FactoryEntry')
  const { api } = setup(f.proposed)
  const old = window.oxe
  const get = vi.spyOn(api,'get')
  // A slow catalog must not delay opening the scope already confirmed by get().
  api.projects = () => new Promise(() => {})
  const callbacks = new Set<(e:FactoryChanged)=>void>()
  api.onChanged = cb => { callbacks.add(cb); return () => callbacks.delete(cb) }
  vi.stubGlobal('oxe',{ ...old, factory:api })
  try {
    const view = render(<><p>request_approval</p><FactoryEntry workspaceId="test" contextual/></>)
    expect(screen.queryByText('Review plan')).toBeNull()
    await act(async () => { callbacks.forEach(cb => cb({ ...f.proposed,workspaceId:'other' })) })
    expect(get).not.toHaveBeenCalled()
    await act(async () => {
      for(let i=0;i<100;i++) callbacks.forEach(cb=>cb(f.proposed))
    })
    expect(get).toHaveBeenCalledTimes(1)
    fireEvent.click(await screen.findByText('Factory · v1'))
    expect(await screen.findByText(/Isolated write/)).toBeTruthy()
    fireEvent.click(screen.getByText('Factory · v1'))
    const review = await screen.findByRole('button',{name:'Review plan'})
    expect(review.getAttribute('aria-haspopup')).toBe('dialog')
    fireEvent.click(review)
    await screen.findByRole('heading',{name:f.proposed.title})
    expect(get).toHaveBeenLastCalledWith({workspaceId:'test',runId:'proposal'})
    expect(api.command).not.toHaveBeenCalled()
    fireEvent.keyDown(screen.getByRole('dialog'),{key:'Escape'})
    await waitFor(() => expect(document.activeElement).toBe(review))
    view.unmount()
    expect(callbacks.size).toBe(0)
  } finally { vi.unstubAllGlobals() }
})

it('shows only matching delegated task details and logs, with text rendered literally', async () => {
  const { FactoryTask } = await import('../../src/components/Factory/FactoryTask')
  const details = vi.fn().mockResolvedValue({
    task:{id:'worker',workspaceId:'test',updatedAt:1000,branch:'fix/orders'},
    diffSummary:{filesChanged:1,insertions:3,deletions:0,summary:'orders.ts'},
    events:[{cursor:1,kind:'run',taskId:'worker',createdAt:1000,text:'<strong>started</strong>'},
      {cursor:2,kind:'run',taskId:'other',createdAt:2000,text:'unrelated event'}]
  })
  vi.stubGlobal('oxe',{...window.oxe,delegation:{details}})
  try {
    const view = render(<FactoryTask key="test" workspaceId="test" taskId="worker" revision={1} close={vi.fn()}/>)
    expect(await screen.findByText('orders.ts')).toBeTruthy()
    expect(screen.getByText('<strong>started</strong>')).toBeTruthy()
    expect(screen.queryByText('unrelated event')).toBeNull()
    view.rerender(<FactoryTask key="other" workspaceId="other" taskId="worker" revision={2} close={vi.fn()}/>)
    expect(await screen.findByText('Task unavailable')).toBeTruthy()
    expect(screen.queryByText('orders.ts')).toBeNull()
  } finally { vi.unstubAllGlobals() }
})

it('explains a definitive rejection and does not retry it as a timeout', async () => {
  const run = f.proposed
  const { api } = setup(run)
  api.command = vi.fn().mockRejectedValue(Error('STALE_REVISION'))
  const reload = vi.fn()
  render(<FactoryActions api={api} run={run} reload={reload} saved={vi.fn()} dirty={false}/>)
  fireEvent.click(screen.getByText('Request approval'))
  expect(await screen.findByText(/Review the new version/)).toBeTruthy()
  expect(screen.queryByText('Retry')).toBeNull()
  expect(reload).toHaveBeenCalledOnce()
})

it('keeps the OxeAgent identity and the bound check while removing the old briefing hash', async () => {
  const { updateDraft, revisionPlan } = await import('../../src/components/Factory/proposal')
  const run=structuredClone(f.proposed)
  run.roles[0].persona='personal:orders'
  run.roles[0].briefingHash='old'
  const plan=revisionPlan(run,updateDraft(run,undefined,run.roles[0].id,'responsibility','Repair order sync'))
  expect(plan?.roles[0].persona).toBe('personal:orders')
  expect(plan?.roles[0].briefingHash).toBeUndefined()
  expect(plan?.nodes.find(n=>n.kind==='check')?.check).toBe('npm-test')
})

it('does not present an unconfirmed merge as a successful delivery', async () => {
  const run = structuredClone(f.merged)
  delete run.delivery!.mergeSha
  const { api } = setup(run)
  render(<FactorySurface api={api} initial="test" initialRun={run.runId} close={vi.fn()}/>)
  await screen.findByRole('heading', { name: run.title })
  const status = document.querySelector('[data-remote="true"] [data-tone]')
  expect(status?.getAttribute('data-tone')).toBe('unknown')
  expect(status?.textContent).toBe('Unable to confirm')
  expect(screen.queryByText('Delivery complete')).toBeNull()
})

it('keeps the approval receipt separate from the paused run', async () => {
  const run = structuredClone(f.approvalPending)
  run.state = 'paused'
  run.queue.reasonCode = 'APPROVED'
  run.allowedActions = []
  const { api } = setup(run)
  render(<FactorySurface api={api} initial="test" initialRun={run.runId} close={vi.fn()}/>)
  await screen.findByText('Ask the original session to start')
  expect(api.command).not.toHaveBeenCalled()
})
