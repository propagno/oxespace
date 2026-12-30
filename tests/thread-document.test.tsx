// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { changeLanguage, i18n } from '../src/i18n'
import { ThreadMarkdown } from '../src/components/Threads/ThreadMarkdown'
import { ThreadDocument } from '../src/components/Threads/ThreadDocument'

const location = { workspaceId: 'thread:project', rootPath: 'C:/project/tree' }
function show(relativePath: string, content?: string) {
  const readFile = vi.fn(async () => {
    if (content === undefined) throw new Error('denied')
    return {content}
  })
  vi.stubGlobal('oxe', { fs: { readFile } })
  render(<ThreadDocument {...location} relativePath={relativePath} />)
  return readFile
}
afterEach(async () => { cleanup(); vi.unstubAllGlobals(); await changeLanguage('en') })

test('a new project cannot display the previous file while a same-name preview is loading', async () => {
  const readFile = vi.fn().mockResolvedValueOnce({ content: 'Heading\nFirst project' })
    .mockRejectedValueOnce(new Error('missing'))
  vi.stubGlobal('oxe', { fs: { readFile } })
  const view = render(<ThreadDocument {...location} relativePath="data.csv" />)
  await screen.findByText('First project')
  view.rerender(<ThreadDocument {...location} rootPath="C:/other" relativePath="data.csv" />)
  expect(screen.queryByText('First project')).toBeNull()
  await screen.findByText(i18n.t('thread:outsideFile.failed', { path: 'data.csv' }))
  expect(readFile).toHaveBeenCalledTimes(2)
})

test.each(['en', 'pt-BR'] as const)('search and page through the CSV without evaluating formulas in %s', async lang => {
  await changeLanguage(lang)
  const rows = Array.from({length:32}, (_, i) => [String(i+1), '"Task; number ' + (i+1) + '"', '=2+2'].join(';'))
  const readFile = show('docs/tasks.csv', ['\uFEFFID;Name;Formula',...rows].join('\r\n'))
  const table = await screen.findByRole('table')
  expect(readFile).toHaveBeenCalledWith({...location,relativePath:'docs/tasks.csv'})
  expect(within(table).getAllByRole('row')).toHaveLength(26)
  expect(screen.getAllByText('=2+2')).toHaveLength(25)
  fireEvent.click(screen.getByRole('button',{name:lang === 'en' ? 'Next page' : 'Próxima página'}))
  expect(within(table).getAllByRole('row')).toHaveLength(8)
  fireEvent.change(screen.getByRole('searchbox'),{target:{value:'NUMBER 14'}})
  expect(screen.getByText('Task; number 14')).toBeVisible()
  expect(within(table).getAllByRole('row')).toHaveLength(2)
})

test('HTML is static and isolated, without scripts, navigable links or remote resources', async () => {
  show('report.html', '<html><body><h1>Report</h1><script>bad()</script><img src="https://example.org/track"><meta http-equiv="refresh" content="0;url=https://example.org"><a href="https://example.org">test</a><form><input></form></body></html>')
  const frame = await screen.findByTitle(/HTML/)
  expect(frame).toHaveAttribute('sandbox', '')
  expect(frame.getAttribute('srcdoc')).toContain('<h1>Report</h1>')
  expect(frame.getAttribute('srcdoc')).not.toMatch(/example\.org|<script|<form|<img|<input|refresh/i)
})

test('a denied read never falls back to any other root', async () => {
  const read = show('docs/denied.csv')
  expect(await screen.findByText(i18n.t('thread:outsideFile.failed', { path:'docs/denied.csv' }))).toBeVisible()
  expect(read).toHaveBeenCalledTimes(1)
})

test('a worktree markdown document is rendered without loading remote images', async () => {
  show('docs/work.md', '# Report\n\n![track](https://example.org/track.png)')
  expect(await screen.findByRole('heading',{name:'Report'})).toBeVisible()
  expect(document.querySelector('img')).toBeNull()
})

test('opens a 32-task CSV from a sibling worktree via a Chat message', async () => {
  const relativePath = 'fixtures/browser-automation/tarefas.csv'
  const path = location.rootPath + '/' + relativePath
  const content = ['ID,Task', ...Array.from({ length: 32 }, (_, i) => `${i + 1},Task ${i + 1}`)].join('\n')
  const readFile = vi.fn(async () => ({ content }))
  vi.stubGlobal('oxe', {
    thread: {
      read: async () => ({ thread: { id:'t', rootPath:'C:/main', workspaceId:location.workspaceId } }),
      resolvePath: async () => ({ kind:'found', via:'absolute', placeId:'tree', path }),
      places: async () => ({ places:[{ kind:'worktree', id:'tree', path:location.rootPath }] })
    },
    fs: { readFile }
  })
  render(<ThreadMarkdown threadId="t" text={'[Controle das 32 tarefas](' + path + ')'} />)
  await userEvent.click(await screen.findByRole('link', {name:'Controle das 32 tarefas'}))
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByText('1–25 of 32')).toBeVisible()
  expect(readFile).toHaveBeenCalledWith({ ...location, relativePath })
  await userEvent.click(within(dialog).getByRole('button', {name:'Next page'}))
  expect(within(dialog).getByText('26–32 of 32')).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('the sheet retains the pinned ID and wrap mode across search', async () => {
  show('notes.csv', 'ID,Title\n1,Alpha\n2,Beta')
  const table = await screen.findByRole('table')
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Pin first column' }))
  await user.click(screen.getByRole('button', { name: 'Wrap cell text' }))
  await user.type(screen.getByRole('searchbox'), 'Beta')
  expect(table).toHaveAttribute('data-pin', 'true')
  expect(table).toHaveAttribute('data-wrap', 'false')
  expect(within(table).getByText('Beta')).toHaveAttribute('title', 'Beta')
  expect(within(table).queryByText('Alpha')).toBeNull()
})
