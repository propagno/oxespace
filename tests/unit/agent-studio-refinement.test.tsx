import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { AgentStudioCanvas } from '../../src/components/OxeAgents/AgentStudioCanvas'
import { AgentStudioRail } from '../../src/components/OxeAgents/AgentStudioRail'
import { discardAgentDrafts } from '../../src/components/OxeAgents/agentDrafts'
import { changeLanguage } from '../../src/i18n'
import { normalizeAgent, useOxeAgentsStore, writeAgentDraft } from '../../src/store/oxe-agents.store'
import { useUIStore } from '../../src/store/ui.store'

const agents = [
  normalizeAgent({ id: 'a', slug: 'one', name: 'Orquídea Azul', brief: 'Original A' }),
  normalizeAgent({ id: 'b', slug: 'two', name: 'Orquídea Rosa', brief: 'Original B' })
]
const tab = (id: string) => screen.getByTestId('studio-tab-' + id)
const select = (slug: string) => fireEvent.click(screen.getByTestId('rail-personal-agent-' + slug))
const studio = () => render(<><AgentStudioRail /><AgentStudioCanvas /></>)
const original = useOxeAgentsStore.getState()

describe.each(['pt-BR', 'en'] as const)('Agent Studio %s', language => {
  beforeEach(async () => {
    await changeLanguage(language)
    useOxeAgentsStore.setState({ agents, loaded: true, selectedId: 'a', loadMemory: vi.fn(), loadSkills: vi.fn() })
    useUIStore.setState({ studioTarget: { kind: 'personal', id: 'a' } })
  })
  afterEach(async () => {
    cleanup()
    agents.forEach(agent => discardAgentDrafts(agent.id))
    useOxeAgentsStore.setState(original)
    useUIStore.setState({ studioTarget: null })
    await changeLanguage('en')
  })

  test('restores the brief by agent across navigation and remount', () => {
    const view = studio()
    fireEvent.change(screen.getByDisplayValue('Original A'), { target: { value: 'Draft A' } })
    fireEvent.click(tab('skills'))
    fireEvent.click(tab('identity'))
    expect(screen.getByDisplayValue('Draft A')).toBeInTheDocument()
    select('two')
    expect(screen.getByDisplayValue('Original B')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Draft A')).toBeNull()
    select('one')
    view.unmount()
    studio()
    expect(screen.getByDisplayValue('Draft A')).toBeInTheDocument()
  })

  test('retains the new skill by agent, removing it on explicit cancel', () => {
    studio()
    fireEvent.click(tab('skills'))
    const skill = () => within(screen.getByTestId('oxe-agent-skills-tab'))
    fireEvent.click(skill().getByRole('button', { name: /^(Nova|New) skill$/i }))
    const values = ['Demo skill', 'Example description', 'Example body']
    skill().getAllByRole('textbox').forEach((el, i) => fireEvent.change(el, { target: { value: values[i] } }))
    fireEvent.click(tab('identity'))
    fireEvent.click(tab('skills'))
    select('two')
    expect(skill().queryByRole('textbox')).toBeNull()
    select('one')
    for (const value of values) expect(skill().getByDisplayValue(value)).toBeInTheDocument()
    fireEvent.click(skill().getByRole('button', { name: /cancel/i }))
    fireEvent.click(tab('identity'))
    fireEvent.click(tab('skills'))
    expect(skill().queryByRole('textbox')).toBeNull()
  })

  test.each(['identity', 'skills'] as const)('saves the original %s revision and keeps rejected changes', async section => {
    const reject = vi.fn(async () => {
      useOxeAgentsStore.setState({ error: 'Revision conflict' })
      return null
    })
    const load = vi.fn(async () => {})
    useOxeAgentsStore.setState({ update: reject, saveSkill: reject, load })
    studio()
    if (section === 'skills') {
      fireEvent.click(tab('skills'))
      fireEvent.click(screen.getByRole('button', { name: /^(Nova|New) skill$/i }))
    }
    const field = section === 'identity'
      ? screen.getByDisplayValue('Original A')
      : within(screen.getByTestId('oxe-agent-skills-tab')).getAllByRole('textbox')[0]
    fireEvent.change(field, { target: { value: 'Important draft' } })
    select('two')
    act(() => {
      useOxeAgentsStore.setState({ agents: [{ ...agents[0], updatedAt: '2031-05-01T00:00:00Z' }, agents[1]] })
    })
    select('one')
    const draft = screen.getByDisplayValue('Important draft')
    fireEvent.submit(draft.closest('form')!)
    expect(await screen.findByText('Revision conflict')).toBeVisible()
    expect(reject).toHaveBeenCalledWith('a', expect.objectContaining({
      expectedRevision: { agentId: 'a', updatedAt: agents[0].updatedAt }
    }))
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button'))
    expect(load).toHaveBeenCalledOnce()
    expect(reject).toHaveBeenCalledOnce()
    expect(screen.getByDisplayValue('Important draft')).toBeVisible()
  })

  test('supports accented search, spacing and keyboard tab navigation', () => {
    studio()
    const filter = screen.getByTestId('agent-studio-rail').querySelector('input')!
    fireEvent.change(filter, { target: { value: '  ORQUIDEA   Az  ' } })
    expect(screen.getByText('Orquídea Azul', { selector: 'h2' })).toBeInTheDocument()
    expect(screen.getByTestId('rail-personal-agent-one')).toBeInTheDocument()
    expect(screen.queryByTestId('rail-personal-agent-two')).toBeNull()
    fireEvent.keyDown(tab('identity'), { key: 'ArrowRight' })
    expect(tab('execution')).toHaveFocus()
    fireEvent.keyDown(tab('execution'), { key: 'End' })
    expect(tab('routines')).toHaveFocus()
    fireEvent.keyDown(tab('routines'), { key: 'Home' })
    expect(tab('identity')).toHaveFocus()
    fireEvent.keyDown(tab('identity'), { key: 'ArrowLeft' })
    expect(tab('routines')).toHaveAttribute('aria-selected', 'true')
  })

  test('returns focus to New agent after Escape and Cancel', () => {
    studio()
    const button = screen.getByTestId('rail-new-agent-button')
    fireEvent.click(button)
    fireEvent.keyDown(screen.getByTestId('agent-create-canvas'), { key: 'Escape' })
    expect(button).toHaveFocus()
    fireEvent.click(button)
    fireEvent.click(within(screen.getByTestId('agent-create-canvas')).getByRole('button', { name: /cancel/i }))
    expect(button).toHaveFocus()
  })
})

describe('agent revisions across IPC versions', () => {
  const draft = { name: 'Demo', expectedRevision: { agentId: 'agent', updatedAt: 'v1' } }
  const bridge = (updatedAt: string) => ({ list: vi.fn(async () => [{ id: 'agent', name: 'Demo', updatedAt }]) })
  test.each(['update agent', 'save skill'])('uses the older %s schema only after verifying the draft revision', async verb => {
    const send = vi.fn().mockRejectedValueOnce(new Error('Unknown ' + verb + ' input field: expectedRevision')).mockResolvedValueOnce(true)
    await expect(writeAgentDraft(bridge('v1'), 'agent', draft, send)).resolves.toBe(true)
    expect(send.mock.calls).toEqual([[draft], [{ name: 'Demo' }]])
  })
  test.each(['Revision conflict', 'Unknown update agent input field: expectedRevision', 'Network failure'])('does not overwrite a changed agent after %s', async message => {
    const send = vi.fn().mockRejectedValue(new Error(message))
    await expect(writeAgentDraft(bridge('v2'), 'agent', draft, send)).rejects.toThrow(message)
    expect(send).toHaveBeenCalledTimes(1)
  })
})
