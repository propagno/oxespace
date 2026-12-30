import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { FactoryApi, FactoryChanged, FactoryReceipt, FactorySnapshot } from '../../shared/types/factory'
import type { FactoryHost, Target } from '../../electron/main/services/factory/runtime'
import { FactoryService } from '../../electron/main/services/factory/service'
import { changeLanguage } from '../../src/i18n'
import FactorySurface from '../../src/components/Factory/FactorySurface'
import { factoryPlan } from '../fixtures/factory'
import { removeTempDir } from '../helpers/removeTempDir'

// Local commits and the real engine, with deterministic agent and forge adapters.
// The UI always has renderer permissions. Coordinator operations stay outside it.
test('reopening observes the failed SHA, its replacement, the PR and the confirmed local merge', async () => {
  const root = mkdtempSync(join(tmpdir(),'factory-ui-'))
  const git = (...args:string[]) => execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid',
    '-c','commit.gpgsign=false','-c','core.hooksPath=NUL',...args],{cwd:root,encoding:'utf8',windowsHide:true}).trim()
  const listeners = new Set<(c:FactoryChanged)=>void>()
  const db = new Database(':memory:')
  const service = new FactoryService(db,()=>true,event => listeners.forEach(cb => cb(event)))
  try {
    await changeLanguage('en')
    for (const file of ['124_factory','125_factory_runtime']) db.exec(readFileSync('electron/main/db/migrations/'+file+'.sql','utf8'))
    service.enable()
    git('init','-q','-b','main')
    git('commit','--allow-empty','-qm','base')
    const plan = { ...factoryPlan, baseSha:git('rev-parse','HEAD') }
    git('switch','-qc','factory/test')
    let sha = plan.baseSha
    let pushed = false
    let opened = false
    let merged = ''
    const target = ():Target => ({repo:'test/orders',base:'main',head:'factory/test',sha,baseSha:plan.baseSha})
    const host:FactoryHost = {
      identity:'test', live:()=>true, capacity:async()=>true, base:async()=>{},
      create:async input => ({ id:input.key, key:input.key, agentProfileId:input.agentProfileId, baseSha:input.branchIntent!.baseRef! }),
      find:async()=>undefined, cancel:async()=>{},
      read:async (_run,node) => {
        if (node.kind === 'implement') {
          writeFileSync(join(root,'orders.json'),JSON.stringify(node.attempt===1 ? [17,17] : [17]))
          git('add','orders.json')
          git('commit','-qm','attempt '+node.attempt)
          sha = git('rev-parse','HEAD')
        }
        return {state:'passed',threadId:node.id+'-'+node.attempt,sha}
      },
      integrate:async()=>sha,
      check:async()=>JSON.parse(git('show',sha+':orders.json')).length===1,
      target:async()=>target(),
      deliver:async effect => {
        if (effect==='push') pushed=true
        if (effect==='create_pr') opened=true
        if (effect==='observe' && opened && !merged) {
          git('switch','-q','main')
          git('merge','--ff-only','factory/test')
          merged=git('rev-parse','HEAD')
        }
        return { push:pushed?'pushed':'pending',checks:opened?'passed':'pending',review:'approved',queued:false,
          merge:merged?'merged':'pending',mergeSha:merged || undefined,
          pr:opened ? {id:'local',number:1,url:'https://example.invalid/pull/1',state:merged?'merged':'open'} : undefined }
      }
    }
    const workspaceId='demo'
    const origin={root,workspaceId,user:false,owner:'thread:coordinator',host}
    const renderer={root,workspaceId,user:true,owner:'renderer'}
    const api={
      get:async input=>service.call(renderer,'get',input),
      list:async input=>service.call(renderer,'list',input),
      events:async input=>service.call(renderer,'events',input),
      command:async input=>service.call(renderer,'command',input),
      onChanged(cb){ listeners.add(cb); return ()=>listeners.delete(cb) }
    } as FactoryApi
    const receipt=service.call(origin,'command',{workspaceId,requestId:'plan',action:'propose',plan}) as FactoryReceipt
    const key={workspaceId,runId:receipt.runId}
    const read=()=>service.call(origin,'get',key) as FactorySnapshot
    const command=(action:string,extra={},confirmed?:Target)=>{
      const {revision,planRevision}=read()
      service.call({...origin,confirmed},'command',{...key,action,requestId:action,expectedRevision:revision,planRevision,...extra})
    }
    const until=(predicate:(s:FactorySnapshot)=>boolean)=>vi.waitFor(()=>expect(predicate(read()),JSON.stringify(read().queue)).toBe(true),{timeout:20000})
    const open=()=>render(<FactorySurface initial={workspaceId} initialRun={key.runId} api={api} close={vi.fn()}/>)
    command('request_approval')
    const first=open()
    fireEvent.click(await screen.findByText('Approve plan'))
    await act(async()=>{ fireEvent.click(screen.getAllByRole('button',{name:'Approve plan'}).at(-1)!) })
    expect(read().state).toBe('paused')
    first.unmount()
    expect(listeners.size).toBe(0)
    command('start')
    await until(r=>r.state==='blocked')
    const failed=read().evidence!.find(e=>e.result==='failed')!
    const second=open()
    fireEvent.click(await screen.findByText('3/4'))
    expect(screen.getByText(new RegExp(failed.id))).toBeTruthy()
    expect(screen.queryByText('Request correction')).toBeNull()
    second.unmount()
    command('request_correction',{nodeId:failed.nodeId,evidenceId:failed.id,candidateSha:failed.candidateSha})
    await until(r=>r.state==='awaiting_merge')
    expect(read().candidateSha).not.toBe(failed.candidateSha)
    expect(read().gates[0].approved).toBe(4)
    command('push',{},target())
    await until(r=>r.delivery?.push==='pushed')
    command('create_pr',{},target())
    await until(r=>!!r.delivery?.pr)
    const third=open()
    await screen.findByText('4/4')
    expect(screen.queryByText('Merged')).toBeNull()
    third.unmount()
    command('request_merge',{},target())
    await until(r=>r.state==='awaiting_merge' && r.queue.reasonCode!=='DELIVERY_IN_PROGRESS')
    command('reconcile')
    await until(r=>r.state==='merged')
    open()
    expect(await screen.findByText('Merged')).toBeTruthy()
    expect(read().delivery?.mergeSha).toBe(git('rev-parse','main'))
  } finally {
    cleanup()
    await service.stop()
    db.close()
    removeTempDir(root)
  }
},90000)
