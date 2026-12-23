import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ThreadEvent } from '../../shared/types/thread'
import { taskNoticeState, taskNotificationId } from '../../shared/native-session-text'
import { ThreadMessageRow } from '../../src/components/Threads/ThreadMessageRow'
import { changeLanguage } from '../../src/i18n'

// OXE-558 (QA-Chat, frame j2-dark-019): the line Claude Code's <task-notification> becomes said "Tarefa em segundo plano
// finished": the provider's status, raw and in English, and no word of which task ended.

const notice = (status?: string, taskId = 'a42b54b6b3f5c5c90', summary = '') => ['<task-notification>', `<task-id>${taskId}</task-id>`,
  ...(status ? [`<status>${status}</status>`] : []), ...(summary ? [`<summary>${summary}</summary>`] : []), '</task-notification>'].join('\n')

function row(text: string, events: ThreadEvent[] = []) {
  const props = { event: { type: 'message' as const, id: 'native:9', role: 'user' as const, text }, turnEvents: events, snapshot: null, onCopy: () => {}, onQuickReply: () => {}, onQuote: () => {} }
  return render(<ThreadMessageRow {...(props as unknown as Parameters<typeof ThreadMessageRow>[0])} />)
}

afterEach(async () => {
  cleanup()
  await changeLanguage('en')
})

describe('OXE-558 · background task notices in the interface language', () => {
  it('a finished background task is announced in the interface language', async () => {
    await changeLanguage('pt-BR')
    row(notice('completed'))
    expect(screen.getByRole('note').textContent).toBe('Tarefa em segundo plano concluída')
    expect(screen.getByRole('note').textContent).not.toMatch(/completed|finished/)
  })

  it('every provider status maps to a translated word', async () => {
    expect(['completed', 'failed', 'killed', 'stopped', 'cancelled', 'whatever', ''].map(taskNoticeState)).toEqual(['completed', 'failed', 'stopped', 'stopped', 'stopped', 'finished', 'finished'])
    await changeLanguage('pt-BR')
    const said = (status?: string) => { const { unmount } = row(notice(status)); const text = screen.getByRole('note').textContent; unmount(); return text }
    expect([said('failed'), said('killed'), said(undefined), said('paused')]).toEqual([
      'Tarefa em segundo plano falhou', 'Tarefa em segundo plano foi interrompida', 'Tarefa em segundo plano terminou', 'Tarefa em segundo plano terminou'])
  })

  it('the notice names the task by its description', async () => {
    expect(taskNotificationId(notice('completed'))).toBe('a42b54b6b3f5c5c90')
    const task: ThreadEvent = { type: 'subagent', id: 'claude-task:s:a42b54b6b3f5c5c90', action: 'Background agent', state: 'completed', receiverThreadIds: ['a42b54b6b3f5c5c90'], agents: [], prompt: 'Analyze T3 Code repo' }
    await changeLanguage('pt-BR')
    row(notice('completed', 'a42b54b6b3f5c5c90', 'Agent "Analyze T3 Code repo" completed'), [task])
    expect(screen.getByRole('note').textContent).toBe('Tarefa em segundo plano concluída: Analyze T3 Code repo')
    expect(screen.getByRole('note').textContent).not.toContain('a42b54b6b3f5c5c90')
  })
})
