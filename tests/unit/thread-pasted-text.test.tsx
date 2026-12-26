// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { composeMessageWithContext, createPastedTextItem, parsePastedTextBlocks, stripPastedTextWrappers } from '../../shared/types/composer-context'
import { ThreadMessageBody } from '../../src/components/Threads/ThreadMessageRow'

describe('assistant text before and after a second batch', () => {
  it.each([
    ['Oi!', ' Tudo bem?', 'Oi!', 'Oi! Tudo bem?'],
    ['   ', 'Resposta', '', 'Resposta'],
    ['###', ' Resposta', '', 'Resposta']
  ])('renders the available Markdown for %j without waiting for completion', (first, next, initial, combined) => {
    const { container, rerender } = render(<ThreadMessageBody text={first} role="assistant" streaming />)
    expect(container.textContent?.trim()).toBe(initial)
    rerender(<ThreadMessageBody text={first + next} role="assistant" streaming />)
    expect(container.textContent?.trim()).toBe(combined)
  })
})

describe('pasted-text serialization and rendering in OxeChat', () => {
  it('parses serialized <pasted_text> blocks without leaking XML tags', () => {
    const pasted = '# Tarefa\n\nLinha 1\nLinha 2'
    const raw = composeMessageWithContext('Revise isso:', [createPastedTextItem(pasted)])

    const parsed = parsePastedTextBlocks(raw)
    expect(parsed.text).toBe('Revise isso:')
    expect(parsed.pastedBlocks).toHaveLength(1)
    expect(parsed.pastedBlocks[0].lineCount).toBe(4)
    expect(parsed.pastedBlocks[0].charCount).toBe(pasted.length)
    expect(parsed.pastedBlocks[0].content).toBe(pasted)
    expect(stripPastedTextWrappers(raw)).toBe(`Revise isso:\n\n${pasted}`)
  })

  it('renders clean preview and expanded markdown without raw <pasted_text> tags', () => {
    const body = Array.from({ length: 20 }, (_, i) => `Linha ${i + 1}: detalhe importante do prompt.`).join('\n')
    const raw = composeMessageWithContext('Segue o contexto:', [createPastedTextItem(body)])

    const { container } = render(<ThreadMessageBody text={raw} role="user" />)

    expect(container.textContent).toContain('Segue o contexto:')
    expect(container.textContent).toContain('Linha 1: detalhe importante')
    expect(container.textContent).not.toContain('<pasted_text')
    expect(container.textContent).not.toContain('</pasted_text>')

    const toggle = screen.getByRole('button')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('Linha 20: detalhe importante')
    expect(container.textContent).not.toContain('<pasted_text')
    expect(container.textContent).not.toContain('</pasted_text>')
  })
})
