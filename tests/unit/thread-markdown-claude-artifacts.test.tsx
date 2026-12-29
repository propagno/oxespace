import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import DOMPurify from 'dompurify'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { changeLanguage } from '../../src/i18n'
import { ThreadMarkdown } from '../../src/components/Threads/ThreadMarkdown'
import { claudeArtifactUrl } from '../../src/components/Threads/ClaudeArtifactCard'
import { confirmExternalLink } from '../../src/components/ExternalLinks/ExternalLinkDialog'
import { useThreadWorkbenchStore } from '../../src/store/thread-workbench.store'
import { useUIStore } from '../../src/store/ui.store'

vi.mock('../../src/components/ExternalLinks/ExternalLinkDialog', () => ({
  confirmExternalLink: vi.fn(async () => false)
}))
vi.mock('mermaid', () => ({ default: {
  initialize: vi.fn(), parse: vi.fn(async () => true),
  render: vi.fn(async () => ({ svg: '<svg><text>Flow</text></svg>' }))
} }))

it('recognizes the native Claude Code artifact route', () => {
  const target = 'https://claude.ai/code/artifact/5fbea6f3-1234'
  expect(claudeArtifactUrl(target)).toBe(target)
  expect(claudeArtifactUrl(target + '/other')).toBeNull()
})

const url = 'https://claude.ai/public/artifacts/7c570ef8-1102-477b-8fca-e2ad28c68b01?v=2#chart'

beforeEach(() => {
  useThreadWorkbenchStore.setState({ views: {}, focusedId: 'other' })
  useUIStore.setState({ pendingWebPreviewByWorkspace: {} })
})
afterEach(async () => {
  cleanup()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  await changeLanguage('en')
})

it('keeps the destination visible and only opens or copies it on explicit keyboard activation', async () => {
  const user = userEvent.setup()
  const writeText = vi.fn(async () => true)
  const openExternal = vi.fn()
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('oxe', { app: { openExternal }, clipboard: { writeText } })
  const { container } = render(<ThreadMarkdown threadId="origin" text={`[**other.example**](${url})`} />)
  const card = screen.getByRole('group', { name: 'Claude artifact' })
  expect(card).toHaveTextContent('other.example')
  expect(card).toHaveTextContent(url)
  expect(container.querySelector('a, img, iframe, webview, embed, object')).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
  expect(writeText).not.toHaveBeenCalled()
  expect(confirmExternalLink).not.toHaveBeenCalled()
  expect(useUIStore.getState().pendingWebPreviewByWorkspace).toEqual({})
  expect(useThreadWorkbenchStore.getState().views).toEqual({})

  await user.tab()
  expect(screen.getByRole('button', { name: 'Open in built-in Browser' })).toHaveFocus()
  await user.keyboard('{Enter}')
  expect(useUIStore.getState().pendingWebPreviewByWorkspace).toEqual({ 'thread:origin': url })
  expect(useThreadWorkbenchStore.getState().views.origin.panel).toBe('preview')
  expect(useThreadWorkbenchStore.getState().views.other).toBeUndefined()
  await user.tab()
  await user.keyboard(' ')
  expect(writeText).toHaveBeenCalledWith(url)
  await user.tab()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(confirmExternalLink).toHaveBeenCalledWith(expect.objectContaining({
    host: 'claude.ai', source: 'markdown', text: 'other.example', url
  })))
  expect(openExternal).not.toHaveBeenCalled()
})

it('recognizes bare and inline Claude links during streaming, preserving ordinary links and literal fences', async () => {
  await changeLanguage('pt-BR')
  const text = [
    'https://claude.ai/artifact/AbCd123.', '`https://claude.ai/artifacts/example_1/`',
    '[Chat](https://claude.ai/chat/123) [Docs](https://example.org/artifact/123)', '~~~txt\n' + url + '\n~~~'
  ].join('\n\n')
  const view = render(<ThreadMarkdown text={text} streaming />)
  expect(screen.getAllByRole('group', { name: 'Artefato do Claude' })).toHaveLength(2)
  view.rerender(<ThreadMarkdown text={text} />)
  const cards = screen.getAllByRole('group', { name: 'Artefato do Claude' })
  expect(cards).toHaveLength(2)
  expect(screen.getAllByRole('link')).toHaveLength(2)
  expect(view.container.querySelector('pre code')).toHaveTextContent(url)
  expect(within(cards[0]).getByRole('button', { name: 'Copiar link' })).toBeEnabled()
  expect(within(cards[0]).getByRole('button', { name: 'Abrir no seu navegador' })).toBeEnabled()
  fireEvent.click(within(cards[0]).getByRole('button', { name: 'Abrir no Browser integrado' }))
  expect(useUIStore.getState().pendingWebPreviewByWorkspace['thread:other']).toBe('https://claude.ai/artifact/AbCd123')
})

it('rejects disguised hosts, credentials, non-HTTPS and unrelated or malformed paths', () => {
  for (const href of [
    'http://claude.ai/artifact/x', 'https://claude.ai.fake.example/artifact/x',
    'https://sub.claude.ai/artifact/x', 'https://claude.ai@other.example/artifact/x',
    'https://user@claude.ai/artifact/x', 'https://claude.ai:444/artifact/x',
    'https://claude.ai/artifacts/', 'https://claude.ai/public/artifacts/a/b',
    'https://claude.ai/chat/../artifact/x', 'https://claude.ai/artifact/%2f',
    'https://claude.ai/chat/x?next=/artifact/x', url + 'x'.repeat(2048)
  ]) expect(claudeArtifactUrl(href), href).toBeNull()
})

it('shows only static HTML on demand and restores the exact code', async () => {
  const code = '<h2 onclick="bad()">Welcome</h2><script>bad()</script><style>p{display:none}</style>' +
    '<iframe src="https://example.org"></iframe><img src="https://example.org/x">' +
    '<a href="https://example.org">Text</a><details open><summary>More</summary>Info</details>'
  const text = '~~~html:index.html\n' + code + '\n~~~'
  const view = render(<ThreadMarkdown text={text} streaming />)
  expect(screen.queryByRole('button', { name: 'Static HTML preview' })).toBeNull()
  view.rerender(<ThreadMarkdown text={text} />)
  expect(screen.queryByRole('heading')).toBeNull()
  const toggle = screen.getByRole('button', { name: 'Static HTML preview' })
  fireEvent.click(toggle)
  const preview = await screen.findByRole('region', { name: 'Static HTML preview' })
  expect(within(preview).getByRole('heading')).toHaveTextContent('Welcome')
  expect(preview.querySelector('details')).toBeTruthy()
  expect(preview.querySelector('script, style, iframe, img, a, [onclick], [open], [src], [href]')).toBeNull()
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(toggle)
  expect(view.container.querySelector('pre code')?.textContent?.trimEnd()).toBe(code)
})

it('shows the empty preview message if the sanitizer cannot return a fragment', async () => {
  const purifier: { sanitize(input: string, options: { RETURN_DOM_FRAGMENT: true }): DocumentFragment | null } = DOMPurify
  render(<ThreadMarkdown text={'~~~html\n<p>Example</p>\n~~~'} />)
  vi.spyOn(purifier, 'sanitize').mockReturnValue(null)
  fireEvent.click(screen.getByRole('button', { name: 'Static HTML preview' }))
  expect(await screen.findByRole('region', { name: 'Static HTML preview' })).toHaveTextContent('No static content to display.')
})

it('uses the current inline diagram controls for a named Mermaid fence', async () => {
  render(<ThreadMarkdown text={'~~~Mermaid:flow.mmd\ngraph TD\nA --> B\n~~~'} />)
  expect(await screen.findByRole('img', { name: 'Diagram' })).toHaveTextContent('Flow')
  fireEvent.click(screen.getByRole('button', { name: 'Show code' }))
  expect(screen.getByText(/A --> B/)).toBeVisible()
})
