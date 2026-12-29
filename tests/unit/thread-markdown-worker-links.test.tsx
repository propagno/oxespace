import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import '../../src/i18n'
import { ThreadMarkdown } from '../../src/components/Threads/ThreadMarkdown'
import { openPlaceFile } from '../../src/components/Threads/openPlaceFile'
import { parseThreadMarkdown } from '../../src/components/Threads/threadRenderCore'
import { resetThreadRenderClientForTest, warmThreadRenderWorker } from '../../src/components/Threads/threadRenderClient'
import { installStubWorker, renderWorker } from '../oxe160/oxe125/render-worker-stub'

vi.mock('../../src/components/Threads/openPlaceFile', () => ({ openPlaceFile: vi.fn() }))

afterEach(() => {
  cleanup()
  resetThreadRenderClientForTest()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('a paginated worker table keeps Windows file links and the original turn after streaming', async () => {
  vi.useFakeTimers()
  installStubWorker()
  warmThreadRenderWorker()
  const path = 'C:/Projetos/Aracaju/docs/tarefas.csv'
  const resolvePath = vi.fn(async () => ({ kind: 'found', path, placeId: 'tree', via: 'absolute' }))
  vi.stubGlobal('oxe', { thread: { resolvePath } })
  const text = ['| Local | Resultado |', '| --- | --- |',
    ...Array.from({ length: 124 }, (_, i) => '| Sergipe | Registro de validação ' + i + ' |'),
    '| Aracaju | [Controle das tarefas](' + path + ') |'
  ].join('\n')
  const view = (streaming: boolean) => <ThreadMarkdown text={text} streaming={streaming} threadId="project" turnId="turn" />
  const ui = render(view(true))
  act(() => { vi.advanceTimersByTime(100) })
  ui.rerender(view(false))
  const worker = renderWorker()!
  expect(worker.posted.map(request => request.text)).toEqual([text])
  worker.reply({ id: worker.posted[0].id, tree: parseThreadMarkdown(text) })
  vi.useRealTimers()
  expect(ui.container.querySelectorAll('tbody tr')).toHaveLength(100)
  fireEvent.click(ui.container.querySelector('[data-ui="md-table"] button')!)
  expect(ui.container.querySelectorAll('tbody tr')).toHaveLength(125)
  const link = ui.getByRole('link', { name: 'Controle das tarefas' })
  expect(link).toHaveAttribute('href', '#')
  expect(resolvePath).not.toHaveBeenCalled()
  fireEvent.click(link)
  await waitFor(() => expect(openPlaceFile).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'project', path, placeId: 'tree' })))
  expect(resolvePath).toHaveBeenCalledWith('project', path, { turnId: 'turn' })
})
