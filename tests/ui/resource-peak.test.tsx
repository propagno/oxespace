// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ResourceSnapshot } from '../../shared/types/resources'
import { ResourcePanel } from '../../src/components/Background/ResourcePanel'
import { ResourceStatus } from '../../src/components/Background/ResourceStatus'
import { refreshResources } from '../../src/components/Background/useResources'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../src/store/thread.store', () => ({ useThreadStore: () => [] }))
vi.mock('../../src/store/workspace.store', () => ({ useWorkspaceStore: () => [] }))
vi.mock('../../src/store/background.store', () => ({
  useBackgroundStore: Object.assign(() => ({}), { getState: () => ({
    jobsByWorkspace: { workspace: [{ id: 'build', label: 'sensitive', command: 'npm run build' }] }
  }) })
}))
vi.mock('../../src/ui', () => ({
  Button: ({ children, ...rest }: ComponentProps<'button'>) => <button {...rest}>{children}</button>,
  ConfirmDialog: () => null, ErrorState: () => null
}))

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('uses one poll for the footer and panel, preserving a sanitized RSS peak after the job has exited', async () => {
  const mib = 2 ** 20
  const totals = { processes: 1, cpuPercent: 10, memoryBytes: 700 * mib, privateResidentBytes: 500 * mib, readBps: 0, writeBps: 0 }
  const sample: ResourceSnapshot = {
    ...totals, at: 10_000, partial: false, warming: false, ioAvailable: false,
    availableMemory: 300 * mib, systemMemory: 2000 * mib,
    groups: [{ ...totals, kind: 'job', rootPid: 1, pids: [1], workspaceId: 'workspace', jobId: 'build' }]
  }
  const light = { ...totals, privateResidentBytes: 80 * mib, memoryBytes: 150 * mib }
  const resourceUsage = vi.fn(async () => sample).mockResolvedValueOnce(sample).mockResolvedValueOnce({
    ...sample, ...light, at: 25_000, availableMemory: 1200 * mib,
    groups: [{ ...light, kind: 'app', rootPid: 2, pids: [2] }]
  })
  vi.stubGlobal('oxe', { app: { platform: 'win32' }, diagnostics: { resourceUsage } })
  render(<><ResourceStatus /><ResourcePanel /></>)
  const button = await screen.findByRole('button', { name: /^resources\.title/ })
  await waitFor(() => expect(button.textContent).toContain('500 MiB resources.short.privateRam'))
  expect(button.getAttribute('aria-label')).toContain(button.querySelector('span')!.textContent)
  expect(screen.getByText('resources.privateRam').querySelector('b')?.textContent).toBe('500 MiB')
  expect(resourceUsage).toHaveBeenCalledTimes(1)
  await act(() => refreshResources())
  expect(button.textContent).toContain('80 MiB')
  expect(button.getAttribute('aria-label')).toContain(button.querySelector('span')!.textContent)
  expect(screen.getByText('resources.peak 10.0% · 700 MiB RSS')).toBeTruthy()
  const section = screen.getByTestId('resource-memory-peak') as HTMLDetailsElement
  expect(section.open).toBe(false)
  fireEvent.click(section.querySelector('summary')!)
  expect(section.open).toBe(true)
  expect(section.textContent).toContain('700 MiB RSS')
  expect(section.textContent).toContain('resources.available · 300 MiB')
  expect(section.textContent).toContain('resources.jobType.build')
  expect(section.textContent).toContain('resources.gap')
  expect(section.textContent).not.toMatch(/sensitive|npm run|workspace|privateRam/)
  expect(resourceUsage).toHaveBeenCalledTimes(2)
})
