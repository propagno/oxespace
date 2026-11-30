import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ThreadEvent, ThreadSnapshot } from '../../shared/types/thread'
import { SessionTools } from '../../src/components/Threads/ThreadSessionSections'
import { sessionToolUse } from '../../src/components/Threads/threadSessionModel'
import { changeLanguage } from '../../src/i18n'

// OXE-559 (QA-Chat, frame j6-dark-010): "Tools used in this conversation" showed the internal id `fileChange` beside
// Bash and Read, and counted the app's own "Tool result" rows as a tool.

const thread: ThreadSnapshot['thread'] = { id: 't-tools', workspaceId: 'ws', projectId: 'p', rootPath: '/repo', provider: 'codex', nativeSessionId: 'native', title: 'Tools', pinned: false, status: 'idle', createdAt: 1, updatedAt: 1 }
const tool = (id: string, name: string): ThreadEvent => ({ type: 'tool', id, name, state: 'completed', detail: '' })

beforeEach(async () => { await changeLanguage('pt-BR') })
afterEach(async () => { cleanup(); await changeLanguage('en') })

describe('OXE-559 · tools used in the conversation', () => {
  it('used tools are listed with readable names', () => {
    const events = [tool('a', 'fileChange'), tool('b', 'fileChange'), tool('c', 'Bash'), tool('d', 'Read'), tool('e', 'Tool result')]
    expect(sessionToolUse(events).map(entry => entry.name)).toEqual(['fileChange', 'Bash', 'Read'])
    render(<SessionTools snapshot={{ thread, events }} running={false} onOpenPanel={() => {}} />)
    const list = screen.getByRole('list', { name: 'Ferramentas usadas nesta conversa' })
    expect(within(list).getByText('Edições de arquivo')).toBeInTheDocument()
    expect(list.textContent).not.toContain('fileChange')
    expect(list.textContent).not.toContain('Tool result')
    expect(within(list).getByText('Bash')).toBeInTheDocument()
  })
})
