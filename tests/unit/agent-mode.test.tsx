import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { AgentRuntimeState } from '../../shared/types/agent-runtime'
import type { ConversationThread } from '../../shared/types/thread'
import type { OxePersonalAgentView } from '../../src/store/oxe-agents.store'
import { deriveAgentStarterPrompts } from '../../src/components/OxeAgents/agentPresentation'
import { changeLanguage } from '../../src/i18n'
import { directThreads, lastConversation, rememberSelection, readSelection } from '../../src/components/Agent/agentNavigation'
import { RuntimePicker, acceptState } from '../../src/components/Agent/RuntimePicker'

const target = { kind: 'direct', conversationId: 'short' } as const
const active = { provider: 'codex', accountRef: null } as const
const pending = { provider: 'claude', accountRef: null } as const
const base: AgentRuntimeState = { target, revision: 3, active, phase: 'ready' }

describe('Agent conversations', () => {
  const original = Object.getOwnPropertyDescriptor(window, 'oxe')
  beforeEach(async () => { await changeLanguage('pt-BR') })
  afterEach(() => {
    cleanup()
    if (original) Object.defineProperty(window, 'oxe', original)
    else Reflect.deleteProperty(window, 'oxe')
    sessionStorage.clear()
  })
  test('generates suggestions in the active language', async () => {
    expect(deriveAgentStarterPrompts({ brief: 'review' }, [])[0]).toBe('Revisar o material')
    expect(deriveAgentStarterPrompts({ brief: 'Revisar introduções' }, [])).toEqual(['Revisar a abertura do roteiro', 'Sugerir duas primeiras frases'])
    expect(deriveAgentStarterPrompts({ brief: '' }, [])).toEqual([])
    await changeLanguage('en')
    expect(deriveAgentStarterPrompts({ brief: 'Review short introductions' }, [])).toEqual(['Review the opening of the script', 'Suggest two opening lines'])
    expect(deriveAgentStarterPrompts({ brief: 'Code review' }, [])).toContain('Identify missing tests')
    expect(deriveAgentStarterPrompts({ brief: 'review' }, [])[0]).toBe('Review the material')
  })
  test('keeps project personas in Chat and restores the selected subject per agent', () => {
    const rows = [
      { id: 'one', projectId: 'oxeagent:a', updatedAt: 10, status: 'approval' },
      { id: 'two', projectId: 'oxeagent:a', updatedAt: 20 },
      { id: 'three', projectId: 'repo', customAgentId: 'personal:a' },
      { id: 'removed', projectId: 'oxeagent:a', archived: true },
      { id: 'old-owner', projectId: 'oxeagent:a', agentOwnerId: 'previous' }
    ] as ConversationThread[]
    const map = directThreads(rows, [{ id: 'alpha', slug: 'a' }] as OxePersonalAgentView[])
    expect(map.get('alpha')?.map(item => item.id)).toEqual(['two', 'one'])
    rememberSelection('alpha', 'one')
    rememberSelection(null, undefined, 'studio')
    expect(readSelection().channelId).toBe('studio')
    expect(lastConversation('alpha')).toBe('one')
  })
  test('rejects older revisions and other conversations and members', () => {
    for (const next of [null, undefined, { ...base, revision: 2 }, { ...base, target: { ...target, conversationId: 'other' } },
      { ...base, target: { kind: 'channelMember' as const, channelId: 'a', agentId: 'alpha' } }]) {
      expect(acceptState(target, base, next)).toBe(base)
    }
    const member = { kind: 'channelMember', channelId: 'a', agentId: 'alpha' } as const
    expect(acceptState(member, undefined, { ...base, target: { ...member, agentId: 'beta' } })).toBeUndefined()
  })
  function mount(state: AgentRuntimeState) {
    const bridge = {
      getRuntime: vi.fn(async () => state),
      listChoices: vi.fn(async () => [{ choice: pending, label: 'Claude Work', enabled: true }]),
      previewSwitch: vi.fn(async () => ({ previewId: 'preview', revision: state.revision, disclosure: ['identity', 'conversation', 'approvedMemory', 'channel', 'sharedProfile'], requiresConsent: true })),
      requestSwitch: vi.fn(async () => ({ ...state, revision: 4, phase: 'afterTurn', pending })),
      cancelSwitch: vi.fn(async () => base)
    }
    Object.defineProperty(window, 'oxe', { value: { agentRuntime: bridge }, configurable: true })
    render(<RuntimePicker target={state.target} initial={state}/>)
    fireEvent.click(screen.getByRole('button'))
    return bridge
  }
  test('a preview alone never shares data and double click submits once', async () => {
    const bridge = mount(base)
    fireEvent.click(await screen.findByText('Claude Work'))
    fireEvent.click(await screen.findByText('Revisar troca'))
    const confirm = await screen.findByText('Compartilhar e trocar')
    for (const label of ['Identidade e instruções do agente', 'Histórico desta conversa', 'Memória aprovada', 'Contexto compartilhado do canal', 'Perfil compartilhado']) {
      expect(screen.getByText(label)).toBeTruthy()
    }
    expect(bridge.requestSwitch).not.toHaveBeenCalled()
    fireEvent.click(confirm)
    fireEvent.click(confirm)
    await waitFor(() => expect(bridge.requestSwitch).toHaveBeenCalledTimes(1))
    expect(bridge.requestSwitch).toHaveBeenCalledWith(expect.objectContaining({ target, expectedRevision: 3, previewId: 'preview', consent: true }))
  })
  test('manual release of an uncertain operation does not resend it', async () => {
    const bridge = mount({ ...base, phase: 'outcomeUnknown', pendingOperationId: 'previous' })
    const release = await screen.findByText('Revisei a conversa, liberar sem reenviar')
    expect(bridge.cancelSwitch).not.toHaveBeenCalled()
    fireEvent.click(release)
    await waitFor(() => expect(bridge.cancelSwitch).toHaveBeenCalledWith(expect.objectContaining({ target, pendingOperationId: 'previous', expectedRevision: 3 })))
    expect(bridge.requestSwitch).not.toHaveBeenCalled()
  })
})
