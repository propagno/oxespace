import { readFileSync } from 'node:fs'
import { FactoryService } from '../../electron/main/services/factory/service'
import Database from 'better-sqlite3'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import type { FactoryApi, FactoryChanged, FactoryReceipt } from '../../shared/types/factory'
import { factoryPlan } from '../fixtures/factory'
import { changeLanguage } from '../../src/i18n'
import FactorySurface from '../../src/components/Factory/FactorySurface'

test('the service retains a proposal and a human decision across panel closures', async () => {
  const db = new Database(':memory:')
  try {
    await changeLanguage('en')
    db.exec(readFileSync('electron/main/db/migrations/124_factory.sql','utf8'))
    db.exec(readFileSync('electron/main/db/migrations/125_factory_runtime.sql','utf8'))
    const listeners = new Set<(event:FactoryChanged) => void>()
    const service = new FactoryService(db, () => true, (event:FactoryChanged) => listeners.forEach(cb => cb(event)))
    const origin = { workspaceId:'ws', root:'example', owner:'thread:1', user:false }
    const user = { ...origin, owner:'renderer', user:true }
    const api = {
      list: async input => service.call(user,'list',input),
      get: async input => service.call(user,'get',input),
      events: async input => service.call(user,'events',input),
      command: async input => service.call(user,'command',input),
      saveTemplate: async input => service.call(user,'save_template',input),
      template: async input => service.call(user,'template',input),
      onChanged(cb) { listeners.add(cb); return () => listeners.delete(cb) }
    } as FactoryApi
    const proposal = service.call(origin,'command',{ workspaceId:'ws',requestId:'proposal',action:'propose',plan:factoryPlan }) as FactoryReceipt
    const key = { workspaceId:'ws',runId:proposal.runId }
    const open = () => render(<FactorySurface initial="ws" initialRun={proposal.runId} api={api} close={vi.fn()}/>)
    const first = open()
    await screen.findByText('Request approval')
    first.unmount()
    expect(listeners.size).toBe(0)
    service.call(origin,'command',{ ...key,action:'request_approval',requestId:'request',expectedRevision:1,planRevision:1 })
    const second = open()
    fireEvent.click(await screen.findByText('Approve plan'))
    const dialog = screen.getAllByRole('dialog').at(-1)!
    await act(async () => { fireEvent.click(within(dialog).getByRole('button',{ name:'Approve plan' })) })
    await screen.findByText('Execution disabled')
    second.unmount()
    expect(listeners.size).toBe(0)
    open()
    await screen.findByText('Execution disabled')
    expect(await api.get(key)).toMatchObject({ state:'paused',revision:3,planRevision:1 })
    fireEvent.click(screen.getByText('Team'))
    fireEvent.click(screen.getAllByText('Edit role')[0])
    fireEvent.change(screen.getAllByLabelText('Deliverable')[0],{target:{value:'Replay-safe queue'}})
    fireEvent.click(screen.getByText('Validate changes'))
    const review = screen.getAllByRole('dialog').at(-1)!
    await act(async () => { fireEvent.click(within(review).getByRole('button',{name:'Validate changes'})) })
    await screen.findByText('Request approval')
    const revised = await api.get(key)
    expect(revised).toMatchObject({ state:'proposed',revision:4,planRevision:2 })
    expect(revised.roles[0].deliverable).toBe('Replay-safe queue')
    expect(revised.allowedActions.some(a => a.action === 'start' || a.action === 'approve')).toBe(false)
    fireEvent.click(screen.getByText('Save plan as template'))
    fireEvent.change(screen.getByLabelText('Template name'),{target:{value:'orders'}})
    fireEvent.click(screen.getByText('Save template'))
    await screen.findByText('Template saved')
    const template = await api.template!({ workspaceId:'ws',name:'orders' })
    expect(template.plan.roles[0].deliverable).toBe('Replay-safe queue')
    expect(template.plan.nodes.find(n=>n.kind==='check')?.check).toBe('npm-test')
  } finally { cleanup(); db.close() }
},30000)
