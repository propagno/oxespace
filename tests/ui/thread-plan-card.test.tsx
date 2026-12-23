import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { ThreadEvent } from '../../shared/types/thread'
import { ThreadPlan } from '../../src/components/Threads/ThreadPlan'

/**
 * OXE-561 · the plan card's step signal sits on the label's first line and is spaced from it by a token (the pixels are
 * measured in e2e/thread-plan-card.spec.ts); the conversation card and the Plan panel draw the steps with one component.
 */
const plan: Extract<ThreadEvent, { type: 'plan' }> = { type: 'plan', id: 'p', steps: [
  { label: 'Disparar os dois levantamentos em segundo plano', status: 'completed' },
  { label: 'Rodar os testes de autenticação', status: 'inProgress' },
  { label: 'Comparar os dois repositórios', status: 'pending' }
] }

afterEach(() => cleanup())

describe('OXE-561 · plan step markers', () => {
  it('step status icons are centred on the first line and spaced from the label', () => {
    const css = readFileSync(join(process.cwd(), 'src/components/Threads/ThreadView.css'), 'utf8')
    const rule = css.match(/\.thread-view \.thread-plan\[data-ui="plan-card"\] li > \[data-ui="status-signal"\] \{([^}]*)\}/)
    expect(rule, 'the numbered card styles its signal').not.toBeNull()
    expect(rule![1]).toContain('margin-inline-end: var(--space-2)')
    expect(rule![1]).toContain('vertical-align: text-bottom')
    expect(rule![1]).not.toMatch(/\d+px|#[0-9a-f]{3,8}\b/i)
    const { container } = render(<ThreadPlan event={plan} />)
    for (const item of container.querySelectorAll('li')) {
      expect(item.firstElementChild?.getAttribute('data-ui')).toBe('status-signal')
      expect(item.lastElementChild?.tagName).toBe('SPAN')
    }
  })

  it('the conversation card and the plan panel use the same step marker', () => {
    const card = render(<div className="thread-view"><ThreadPlan event={plan} /></div>).container.querySelector('ol')!.innerHTML
    cleanup()
    const panel = render(<div className="thread-review-body"><ThreadPlan event={plan} /></div>).container.querySelector('ol')!.innerHTML
    expect(panel).toBe(card)
  })
})
