// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '../src/i18n'
import { ThreadMarkdown } from '../src/components/Threads/ThreadMarkdown'
import { PathScopeContext } from '../src/components/PathMenu/PathLink'
import { openPlaceFile } from '../src/components/Threads/openPlaceFile'

vi.mock('../src/components/Threads/openPlaceFile', () => ({ openPlaceFile: vi.fn() }))

const root = 'C:/Projetos/oxe-browser-1627'
function show(text: string, streaming = false) {
  const resolvePath = vi.fn(async (_id: string, path: string) => ({ kind: 'found', path, placeId: 'tree', via: 'absolute' }))
  const openIn = vi.fn(async () => undefined)
  vi.stubGlobal('oxe', { thread: { resolvePath }, app: { openIn, platform: 'win32' } })
  const scope = { workspaceId: 'thread:project', rootPath: root, openInOxespace: vi.fn() }
  render(<PathScopeContext.Provider value={scope}>
    <ThreadMarkdown threadId="conversation" turnId="turn" text={text} streaming={streaming} />
  </PathScopeContext.Provider>)
  return { resolvePath, openIn }
}
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals() })

test.each([false, true])('keeps a screenshot and its archive in one card with separate actions (streaming %s)', async streaming => {
  const preview = '[Visualizar interface implementada](file:///' + root + '/dist/pt-BR.png)'
  const archive = '[Pacote consolidado](file:///' + root + '/dist/browser.zip)'
  const { resolvePath, openIn } = show(preview + ' · ' + archive, streaming)
  const link = await screen.findByRole('link', { name: 'Pacote consolidado' })
  const group = link.closest('p.thread-media-bundle')
  expect(group?.children).toHaveLength(2)
  expect(group?.firstElementChild).toHaveClass('thread-media-preview')
  expect(group?.lastElementChild).toContainElement(link)
  expect(group?.textContent).not.toContain(' · ')
  expect(resolvePath).not.toHaveBeenCalled()
  link.focus()
  await userEvent.keyboard('{Enter}')
  await waitFor(() => expect(openIn).toHaveBeenCalledWith(expect.objectContaining({
    workspaceId:'thread:project', rootPath:root, path:'dist/browser.zip', target:'reveal'
  })))
})

test('does not reformat prose, ordinary downloads or external image links', async () => {
  show('Veja [a imagem](C:/docs/a.png) e [o arquivo](C:/docs/b.zip).\n\n[Log](run.log) · [Status](status.json)\n\n[Site](https://example.org/a.png) · [ZIP](b.zip)')
  expect(await screen.findByRole('link',{name:'Log'})).toBeInTheDocument()
  expect(document.querySelector('.thread-media-bundle')).toBeNull()
  expect(document.querySelector('img')).toBeNull()
})

test.each([false, true])('the four handoff files stay actionable (streaming %s)', async streaming => {
  const paths = ['docs/plano-1.6.26.md', 'docs/tarefas-1.6.26.csv', 'docs/validacao-1.6.26.md', 'dist/qa/browser-chat-post-1626.zip']
  const labels = ['Plano completo', 'Controle das 32 tarefas', 'Relatório de validação', 'Pacote consolidado']
  const { resolvePath, openIn } = show(paths.map((path, i) => '- [' + labels[i] + '](' + root + '/' + path + ')').join('\n'), streaming)
  const links = await screen.findAllByRole('link')
  expect(links).toHaveLength(4)
  expect(resolvePath).not.toHaveBeenCalled()
  for (const [i, link] of links.entries()) {
    expect(link).toHaveAccessibleName(labels[i])
    expect(link).toHaveAttribute('href', '#')
    if (i === 0) { link.focus(); await userEvent.keyboard('{Enter}') }
    else await userEvent.click(link)
    const path = root + '/' + paths[i]
    expect(resolvePath).toHaveBeenCalledWith('conversation', path, { turnId: 'turn' })
    if (i < 3) expect(openPlaceFile).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'conversation', path, placeId: 'tree' }))
  }
  await waitFor(() => expect(openIn).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: 'thread:project', rootPath: root, path: paths[3], target: 'reveal' })))
  expect(openPlaceFile).toHaveBeenCalledTimes(3)
})

test.each(['C:/Projetos/pasta%20com%20espa%C3%A7os/test.csv', 'C:\\Projetos\\pasta%20com%20espa%C3%A7os\\test.csv', 'file:///C:/Projetos/pasta%20com%20espa%C3%A7os/test.csv'])('decodes a local link once %s', async href => {
  const { resolvePath } = show('[**Planilha**](' + href + ')')
  await userEvent.click(await screen.findByRole('link', {name:'Planilha'}))
  expect(resolvePath).toHaveBeenCalledWith('conversation','C:/Projetos/pasta com espaços/test.csv',{turnId:'turn'})
})

test('untrusted paths stay inert', () => {
  const { resolvePath } = show(['javascript:alert(1)', 'C:relative.md', 'C://host/test.md', 'C:/repo/../data.csv', 'C:/repo/a.md:stream', 'C:/repo/%00x.md', 'C:/repo/%ZZ.md', 'file://server/share/remote.md'].map(url => '[file](' + url + ')').join('\n\n'))
  expect(screen.queryByRole('link')).toBeNull()
  expect(resolvePath).not.toHaveBeenCalled()
})
