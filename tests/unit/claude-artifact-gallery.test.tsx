import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ThreadEvent, ThreadHistoryPage, ThreadSnapshot } from '../../shared/types/thread'
import { ThreadHeader } from '../../src/components/Threads/ThreadHeader'
import { readGallery } from '../../src/components/Threads/claudeArtifactGalleryModel'
import { changeLanguage, i18n } from '../../src/i18n'
import { useThreadStore } from '../../src/store/thread.store'
import { useThreadWorkbenchStore } from '../../src/store/thread-workbench.store'
import { useUIStore } from '../../src/store/ui.store'
import { MAX_DRAFT_LENGTH } from '../../src/utils/threadDrafts'

vi.mock('mermaid', () => ({ default: {
  initialize: vi.fn(), parse: vi.fn(async () => true),
  render: vi.fn(async () => ({ svg: '<svg><text>Example</text></svg>' }))
} }))

const url = 'https://claude.ai/code/artifact/One?v=1&token=a%2Bb#chart'
const published = 'https://claude.ai/public/artifacts/One?version=2&x=1#top'
const message = (id: string, text: string): ThreadEvent => ({ type: 'message', id, role: 'assistant', text })
const snapshot = (events: ThreadEvent[], id = 'origin'): ThreadSnapshot => ({
  thread: {
    id, provider: 'claude', projectId: 'proj', workspaceId: 'ws', rootPath: '/repo',
    title: 'Report', pinned: false, status: 'idle', createdAt: 1, updatedAt: 1
  },
  events
})
const page = (events: ThreadEvent[], before?: number): ThreadHistoryPage => ({
  events, before, hasMore: before !== undefined, total: 10
})
const history = vi.fn<() => Promise<ThreadHistoryPage>>()
const writeText = vi.fn(async () => true)
const send = vi.fn()

async function language(lang: 'en' | 'pt-BR') {
  await changeLanguage(lang)
}

function Header({ data }: { data: ThreadSnapshot }) {
  const draft = useThreadStore(state => state.drafts[data.thread.id])
  return <section className="thread-view">
    <ThreadHeader thread={data.thread} agentSnapshot={data} pending={false} running={false}
      onTogglePanel={vi.fn()} onCommand={vi.fn()} onDelegate={vi.fn()} onPin={vi.fn()} />
    <textarea data-thread-composer="true" value={draft ?? ''} readOnly />
  </section>
}

async function open() {
  const user = userEvent.setup()
  act(() => screen.getByRole('button', { name: i18n.t('thread:header.moreActions') }).focus())
  await user.keyboard('{Enter}')
  const name = i18n.t('thread:gallery.title')
  const entry = await screen.findByRole('menuitem', { name })
  act(() => entry.focus())
  await user.keyboard('{Enter}')
  return within(await screen.findByRole('dialog', { name }, { timeout: 3000 }))
}

beforeEach(async () => {
  await language('en')
  useThreadStore.setState({ drafts: { other: 'Keep this' } })
  useThreadWorkbenchStore.setState({ views: {}, focusedId: 'other' })
  useUIStore.setState({ pendingWebPreviewByWorkspace: {} })
  vi.stubGlobal('oxe', { thread: { history, send }, clipboard: { writeText } })
})
afterEach(async () => {
  cleanup()
  history.mockReset()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  await changeLanguage('en')
})

it('loads only on demand across live and native cursors, groups versions and opens the selected full URL in the right cell', async () => {
  const data = snapshot([message('last', published + '\n\n' + published)])
  data.page = page([], 1)
  history.mockResolvedValueOnce(page([message('echo', url)], 0))
    .mockResolvedValueOnce(page([message('inline', '`' + url + '`')], -1))
    .mockResolvedValueOnce(page([message('first', `[Chart](${url})`)]))
  render(<Header data={data} />)
  act(() => useThreadStore.getState().setDraft('origin', 'typed'))
  expect(history).not.toHaveBeenCalled()
  const dialog = await open()
  const versions = await dialog.findByRole('combobox', { name: 'Versions and links for One' })
  expect(history.mock.calls.map(args => [...args].slice(0, 2))).toEqual([['origin', 1], ['origin', 0], ['origin', -1]])
  expect(dialog.getAllByRole('article')).toHaveLength(1)
  expect(dialog.getAllByRole('option')).toHaveLength(2)
  expect(versions).toHaveDisplayValue('Link 2 · Version 2')
  expect(dialog.getByText('Public link')).toBeVisible()
  expect(dialog.getByText(published)).toBeVisible()
  expect(useUIStore.getState().pendingWebPreviewByWorkspace).toEqual({})
  expect(writeText).not.toHaveBeenCalled()
  await userEvent.selectOptions(versions, '0')
  expect(dialog.getByText('Visibility unknown')).toBeVisible()
  expect(dialog.getByText(url)).toBeVisible()
  fireEvent.click(dialog.getByRole('button', { name: 'Copy link' }))
  expect(writeText).toHaveBeenCalledWith(url)
  fireEvent.click(dialog.getByRole('button', { name: 'Open in built-in Browser' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(useUIStore.getState().pendingWebPreviewByWorkspace).toEqual({ 'thread:origin': url })
  expect(useThreadStore.getState().drafts.origin).toBe('typed')
  expect(send).not.toHaveBeenCalled()
})

it('appends once on explicit activation, keeps the latest draft and returns focus to the right composer', async () => {
  const data = snapshot([message('one', url)])
  render(<Header data={data} />)
  const dialog = await open()
  const button = await dialog.findByRole('button', { name: 'Draft an update' })
  act(() => useThreadStore.getState().setDraft('origin', 'My draft  '))
  act(() => button.focus())
  await userEvent.keyboard(' ')
  const field = screen.getByRole('textbox')
  await waitFor(() => expect(field).toHaveFocus())
  const drafts = useThreadStore.getState().drafts
  expect(drafts.origin).toContain('My draft  \n\nUpdate this same Claude artifact')
  expect(drafts.origin).toContain(url)
  expect(drafts.other).toBe('Keep this')
  const again = await open()
  fireEvent.click(await again.findByRole('button', { name: 'Draft an update' }))
  expect(again.getByRole('alert')).toHaveTextContent('already in your draft')
  expect(useThreadStore.getState().drafts).toEqual(drafts)
  act(() => useThreadStore.getState().setDraft('origin', 'x'.repeat(MAX_DRAFT_LENGTH)))
  fireEvent.click(again.getByRole('button', { name: 'Draft an update' }))
  expect(again.getByRole('alert')).toHaveTextContent('limit')
  expect(useThreadStore.getState().drafts.origin).toBe('x'.repeat(MAX_DRAFT_LENGTH))
  expect(send).not.toHaveBeenCalled()
})

it('shows local HTML safely in Portuguese, deduplicates code and targets the chosen version', async () => {
  await language('pt-BR')
  const first = '<h2>Relatório</h2><script>bad()</script><img src="example">'
  const fence = (code: string) => '~~~html:resumo.html\n' + code + '\n~~~'
  render(<Header data={snapshot([message('a', fence(first)), message('b', fence(first)), message('c', fence('<p>Final</p>'))])} />)
  const dialog = await open()
  const versions = await dialog.findByRole('combobox')
  expect(versions).toHaveDisplayValue('Versão 2')
  expect(dialog.getByText(/Local desta conversa/)).toBeVisible()
  await userEvent.selectOptions(versions, '0')
  expect(dialog.queryByRole('region', { name: i18n.t('thread:markdown.htmlPreview') })).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: 'Abrir prévia' }))
  const preview = await dialog.findByRole('region', { name: i18n.t('thread:markdown.htmlPreview') })
  expect(preview).toHaveTextContent('Relatório')
  expect(preview.querySelector('script,img')).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: i18n.t('thread:markdown.copyCode') }))
  expect(writeText).toHaveBeenCalledWith(first)
  fireEvent.click(dialog.getByRole('button', { name: 'Preparar atualização' }))
  expect(useThreadStore.getState().drafts.origin).toContain('“resumo.html” desta conversa com base na versão 1')
  expect(send).not.toHaveBeenCalled()
})

it('keeps partial results on failure, retries without duplicating rows, and restores focus on Escape', async () => {
  history.mockRejectedValueOnce(new Error('private details')).mockResolvedValueOnce(page([message('old', published)]))
  render(<Header data={{ ...snapshot([message('new', url)]), page: page([], 3) }} />)
  const dialog = await open()
  expect(await dialog.findByRole('alert')).toHaveTextContent('Could not read the full history')
  expect(dialog.queryByText(/private details/)).toBeNull()
  expect(dialog.getByText(url)).toBeVisible()
  fireEvent.click(dialog.getByRole('button', { name: 'Try again' }))
  expect(await dialog.findByRole('combobox')).toHaveDisplayValue('Link 2 · Version 1')
  expect(dialog.queryByRole('alert')).toBeNull()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.getByRole('button', { name: 'More actions' })).toHaveFocus())
})

it('drops pending history on conversation switch and ignores user text, code examples and lookalike hosts', async () => {
  let resolve!: (value: ThreadHistoryPage) => void
  history.mockReturnValueOnce(new Promise(done => { resolve = done }))
  const view = render(<Header data={{ ...snapshot([]), page: page([], 1) }} />)
  const dialog = await open()
  expect(await dialog.findByText('Loading conversation history…')).toBeVisible()
  await waitFor(() => expect(history).toHaveBeenCalledOnce())
  view.rerender(<Header data={snapshot([
    { type: 'message', id: 'user', role: 'user', text: url },
    message('code', '~~~txt\n' + published + '\n~~~'),
    message('fake', 'https://claude.ai.example/artifact/abc')
  ], 'other')} />)
  await act(async () => resolve(page([message('stale', url)], -2)))
  expect(screen.queryByRole('dialog')).toBeNull()
  const other = await open()
  expect(await other.findByText('No artifacts in this conversation yet.')).toBeVisible()
  expect(history).toHaveBeenCalledOnce()
})

it('stops at a stalled cursor or changed epoch and never mixes those pages', async () => {
  const data = { ...snapshot([]), sync: { epoch: 'old', revision: 1 }, page: page([], 4) }
  const events = [message('stale', url)]
  for (const older of [page(events, 4), { ...page(events), epoch: 'new' }]) {
    const load = vi.fn(async () => older)
    expect(await readGallery(data, load, new AbortController().signal)).toEqual({ items: [], partial: true })
    expect(load).toHaveBeenCalledOnce()
  }
})

it('reports failed clipboard writes without losing the selected link or draft', async () => {
  render(<Header data={snapshot([message('one', url)])} />)
  const dialog = await open()
  const copy = await dialog.findByRole('button', { name: 'Copy link' })
  writeText.mockRejectedValueOnce(new Error('offline'))
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('unavailable'))
  fireEvent.click(copy)
  expect(await dialog.findByText('Could not copy: URL')).toBeVisible()
  expect(dialog.getByText(url)).toBeVisible()
  expect(useThreadStore.getState().drafts).toEqual({ other: 'Keep this' })
})

it('keeps the active version across light and dark modes without reading history again', async () => {
  const root = document.documentElement
  const initial = root.dataset.mode
  try {
    root.dataset.mode = 'light'
    history.mockResolvedValueOnce(page([message('older', url)]))
    render(<Header data={{ ...snapshot([message('new', published)]), page: page([], 1) }} />)
    const dialog = await open()
    const versions = await dialog.findByRole('combobox')
    expect(dialog.getByText('Public link')).toBeVisible()
    await userEvent.selectOptions(versions, '0')
    root.dataset.mode = 'dark'
    expect(dialog.getByText(url)).toBeVisible()
    expect(versions).toHaveDisplayValue('Link 1 · Version 1')
    expect(history).toHaveBeenCalledOnce()
  } finally {
    if (initial === undefined) delete root.dataset.mode
    else root.dataset.mode = initial
  }
})

it('opens a local diagram on demand with a single copy control', async () => {
  render(<Header data={snapshot([message('one', '~~~mermaid\ngraph TD\nA --> B\n~~~')])} />)
  const dialog = await open()
  const toggle = await dialog.findByRole('button', { name: 'Open preview' })
  expect(dialog.queryByRole('img')).toBeNull()
  expect(dialog.getByRole('button', { name: 'Copy code' })).toBeVisible()
  fireEvent.click(toggle)
  expect(await dialog.findByRole('img', { name: 'Diagram' })).toHaveTextContent('Example')
  expect(dialog.getByRole('button', { name: 'Copy code' })).toBeVisible()
  expect(send).not.toHaveBeenCalled()
})

it('retains named Mermaid versions and distinct unnamed blocks while ignoring non-artifact output', async () => {
  const data = snapshot([
    message('1', '~~~Mermaid:flow.mmd\ngraph TD\nA --> B\n~~~'),
    message('2', '~~~mermaid title="flow.mmd"\ngraph TD\nA --> C\n~~~'),
    message('3', '~~~html\n<p>First</p>\n~~~\n\n~~~html\n<p>Second</p>\n~~~'),
    { type: 'tool', state: 'failed', id: 'tool', name: 'Artifact', detail: url, output: published }
  ])
  const result = await readGallery(data, undefined, new AbortController().signal)
  expect(result?.items.map(item => [item.name, item.versions.length])).toEqual([['flow.mmd', 2], ['HTML', 1], ['HTML', 1]])
})
