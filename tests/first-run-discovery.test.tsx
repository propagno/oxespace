import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FirstRunHost } from '../src/components/Onboarding/FirstRunHost'
import { changeLanguage } from '../src/i18n'
import { useAgentStore } from '../src/store/agent.store'

const previous = useAgentStore.getState()
afterEach(async () => {
  cleanup()
  useAgentStore.setState(previous, true)
  vi.unstubAllGlobals()
  await changeLanguage('en')
})

it.each([false, true])('renders first-run readiness without marking a full health check (cached=%s)', async cached => {
  await changeLanguage('en')
  const rows = [{ provider: 'codex', command: 'codex', status: 'ready' }]
  const getReadiness = vi.fn().mockResolvedValue(cached ? rows : [])
  const discover = vi.fn().mockResolvedValue(rows)
  vi.stubGlobal('oxe', { agent: { getReadiness, discover } })
  useAgentStore.setState({ readiness: [], lastHealthCheckAt: null })
  render(<FirstRunHost onOpenMode={vi.fn()} onStartConversation={vi.fn()} onNewWorkspace={vi.fn()} />)
  expect(await screen.findByRole('img', { name: 'Codex: Ready' })).toBeInTheDocument()
  expect(getReadiness).toHaveBeenCalledOnce()
  if (cached) expect(discover).not.toHaveBeenCalled()
  else expect(discover).toHaveBeenCalledExactlyOnceWith('first-run')
  expect(useAgentStore.getState().lastHealthCheckAt).toBeNull()
  expect(useAgentStore.getState().readiness).toEqual(cached ? rows : [])
})
