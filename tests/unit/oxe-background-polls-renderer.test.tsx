// OXE-516: the renderer's background polls ask less when nobody needs the answer: never while the window is hidden,
// rarely while it is idle or the data is settled, and at once when the person comes back. Fake timers only.
import { act, cleanup, render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetGitBranchCacheForTests, IDLE_REFRESH_INTERVAL_MS, invalidateGitBranch, useGitBranch } from '../../src/hooks/useGitBranch'
import { __resetUserActivityForTests } from '../../src/lib/userActivity'
import { IntegrationsStatusChips, INTEGRATIONS_POLL_MS } from '../../src/components/Workspace/IntegrationsStatusChips'
import { PrStatusBar, PR_FOCUS_MIN_GAP_MS, PR_PENDING_RETRY_MS, PR_SETTLED_POLL_MAX_MS } from '../../src/components/GitHub/PrStatusBar'
import { CREDITS_PENDING_RETRY_MS, useAgentCreditsStore } from '../../src/store/agentCredits.store'
import { emptyAgentCredits, type AgentCreditsSnapshot } from '../../shared/types/agentCredits'
import type { GitHubPrStatus } from '../../shared/types/github'
import type { Workspace } from '../../shared/types/workspace'

const originalOxe = window.oxe
const setDocumentHidden = (hidden: boolean): void => {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden })
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' })
  document.dispatchEvent(new Event('visibilitychange'))
}
const advance = async (ms: number): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
const installOxe = (value: unknown): void => { Object.defineProperty(window, 'oxe', { configurable: true, value }) }

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  setDocumentHidden(false)
  __resetGitBranchCacheForTests()
  __resetUserActivityForTests()
})
afterEach(() => {
  cleanup()
  __resetGitBranchCacheForTests()
  setDocumentHidden(false)
  vi.useRealTimers()
  Object.defineProperty(window, 'oxe', { configurable: true, value: originalOxe })
})

function Branch(): ReactElement { const status = useGitBranch('ws-1', '/repo'); return <span>{status?.branch ?? ''}</span> }

describe('OXE-516 · renderer polls', () => {
  it('keeps the new checkout when the previous branch request finishes last', async () => {
    const status = (branch: string) => ({ branch, detached: false, shortSha: null })
    let finish!: (result: ReturnType<typeof status>) => void
    const old = new Promise<ReturnType<typeof status>>(resolve => { finish = resolve })
    installOxe({ git: { getBranch: vi.fn().mockReturnValueOnce(old).mockResolvedValue(status('new')) } })
    const view = render(<Branch />)
    await act(async () => { invalidateGitBranch('/repo') })
    expect(view.container.textContent).toBe('new')
    await act(async () => { finish(status('old')) })
    expect(view.container.textContent).toBe('new')
  })

  it('does not render subscribers again for an unchanged poll, but publishes a new detached SHA', async () => {
    let sha = 'abc1234'
    const getBranch = vi.fn(async () => ({ branch: null, detached: true, shortSha: sha }))
    installOxe({ git: { getBranch } })
    const rendered = vi.fn()
    function Badge() {
      const status = useGitBranch('ws-1', '/repo')
      rendered()
      return <span>{status?.shortSha}</span>
    }
    const view = render(<Badge />)
    await advance(0)
    rendered.mockClear()
    await advance(10_000)
    expect(getBranch).toHaveBeenCalledTimes(2)
    expect(rendered).not.toHaveBeenCalled()
    sha = 'def5678'
    await advance(10_000)
    expect(view.container.textContent).toBe(sha)
  })

  it('shares a recent mount read without delaying invalidation or caching errors', async () => {
    const getBranch = vi.fn(async () => ({ branch: 'main', detached: false, shortSha: null, error: null }))
    installOxe({ git: { getBranch } })
    const first = render(<Branch />)
    await advance(0)
    first.unmount()
    const next = render(<Branch />)
    await advance(0)
    expect(getBranch).toHaveBeenCalledTimes(1)
    await act(async () => { invalidateGitBranch('/repo') })
    expect(getBranch).toHaveBeenCalledTimes(2)
    next.unmount()
    await advance(1_501)
    getBranch.mockRejectedValueOnce(new Error('offline'))
    const failed = render(<Branch />)
    await advance(0)
    failed.unmount()
    render(<Branch />)
    await advance(0)
    expect(getBranch).toHaveBeenCalledTimes(4)
  })

  it('branch polling stops while hidden and slows down while idle', async () => {
    const getBranch = vi.fn(async () => ({ branch: 'main', detached: false, shortSha: null, error: null }))
    installOxe({ git: { getBranch } })
    render(<Branch />)
    // The poller loads the activity tracker on its own (kept out of the boot bundle).
    await vi.dynamicImportSettled()
    await advance(0)
    expect(getBranch).toHaveBeenCalledTimes(1)
    await advance(10_000)
    expect(getBranch).toHaveBeenCalledTimes(2)

    // Hidden (minimized): a minute passes without a read.
    setDocumentHidden(true)
    await advance(60_000)
    expect(getBranch).toHaveBeenCalledTimes(2)
    // Shown again (CA-7): one read at once, then every 10 s while the person is there.
    await act(async () => { setDocumentHidden(false); await Promise.resolve() })
    expect(getBranch).toHaveBeenCalledTimes(3)
    await advance(60_000)
    expect(getBranch).toHaveBeenCalledTimes(8)

    // Idle (no input for a minute): one read per IDLE_REFRESH_INTERVAL_MS.
    expect(IDLE_REFRESH_INTERVAL_MS).toBe(120_000)
    await advance(100_000)
    expect(getBranch).toHaveBeenCalledTimes(8)
    await advance(10_000)
    expect(getBranch).toHaveBeenCalledTimes(9)
    // A key brings the 10 s cadence back.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    await advance(10_000)
    expect(getBranch).toHaveBeenCalledTimes(10)
  })

  it('integrations chip asks every minute, never while hidden, and MCP does not wait for gh', async () => {
    const getCliStatus = vi.fn(() => new Promise<never>(() => undefined))
    const getStatus = vi.fn(async () => ({ running: true }))
    installOxe({ github: { getCliStatus }, mcpInternal: { getStatus } })
    const workspace = { id: 'ws-1', rootPath: '/repo', name: 'Repo' } as unknown as Workspace
    render(<IntegrationsStatusChips workspace={workspace} isActive />)
    await advance(350)
    expect(getCliStatus).toHaveBeenCalledTimes(1)
    // gh never answered, and the built-in MCP's state was asked anyway.
    expect(getStatus).toHaveBeenCalledTimes(1)
    expect(INTEGRATIONS_POLL_MS).toBe(60_000)
    await advance(59_999)
    expect(getCliStatus).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(getCliStatus).toHaveBeenCalledTimes(2)
    expect(getStatus).toHaveBeenCalledTimes(2)

    setDocumentHidden(true)
    await advance(120_000)
    expect(getCliStatus).toHaveBeenCalledTimes(2)
    await act(async () => { setDocumentHidden(false); await Promise.resolve() })
    expect(getCliStatus).toHaveBeenCalledTimes(3)
    expect(getStatus).toHaveBeenCalledTimes(3)
  })

  it('pull request bar backs off while settled and keeps 30 s while checks run', async () => {
    let checks: GitHubPrStatus['checks'] = [{ name: 'build', workflow: 'CI', state: 'success', url: null }]
    const getPullRequestStatus = vi.fn(async (): Promise<GitHubPrStatus> => ({ number: 42, title: 'PR', state: 'OPEN', isDraft: false, url: null, headRefName: 'feat', baseRefName: 'main', mergeable: null, reviewDecision: null, autoMerge: false, checks }))
    installOxe({ github: { getPullRequestStatus } })
    render(<div><PrStatusBar workspaceId="ws-1" rootPath="/repo" /></div>)
    await advance(0)
    expect(getPullRequestStatus).toHaveBeenCalledTimes(1)
    await advance(30_000)
    expect(getPullRequestStatus).toHaveBeenCalledTimes(2)
    // Unchanged and nothing running: 60 s, 120 s, 240 s, then at most PR_SETTLED_POLL_MAX_MS.
    await advance(59_999)
    expect(getPullRequestStatus).toHaveBeenCalledTimes(2)
    await advance(1)
    expect(getPullRequestStatus).toHaveBeenCalledTimes(3)
    await advance(120_000)
    expect(getPullRequestStatus).toHaveBeenCalledTimes(4)
    await advance(240_000)
    expect(getPullRequestStatus).toHaveBeenCalledTimes(5)
    expect(PR_SETTLED_POLL_MAX_MS).toBe(300_000)
    await advance(300_000)
    expect(getPullRequestStatus).toHaveBeenCalledTimes(6)

    // A check starts running: back to 30 s while it runs.
    checks = [{ name: 'build', workflow: 'CI', state: 'pending', url: null }]
    await advance(300_000)
    expect(getPullRequestStatus).toHaveBeenCalledTimes(7)
    await advance(30_000)
    expect(getPullRequestStatus).toHaveBeenCalledTimes(8)

    // Focus reads again only when the last read is at least PR_FOCUS_MIN_GAP_MS old.
    await act(async () => { window.dispatchEvent(new Event('focus')); await Promise.resolve() })
    expect(getPullRequestStatus).toHaveBeenCalledTimes(8)
    await advance(PR_FOCUS_MIN_GAP_MS)
    await act(async () => { window.dispatchEvent(new Event('focus')); await Promise.resolve() })
    expect(getPullRequestStatus).toHaveBeenCalledTimes(9)
  })

  it('a pending first reading of the PR bar and the GitHub chip is asked for again shortly and never shown as an answer', async () => {
    const pr: GitHubPrStatus = { number: 42, title: 'PR', state: 'OPEN', isDraft: false, url: null, headRefName: 'feat', baseRefName: 'main', mergeable: null, reviewDecision: null, autoMerge: false, checks: [] }
    const prAnswers: unknown[] = [{ pending: true }, { pending: true }, pr]
    const getPullRequestStatus = vi.fn(async () => prAnswers.shift())
    const cliAnswers: unknown[] = [{ available: false, authenticated: false, user: null, host: null, message: null, pending: true }, { available: true, authenticated: true, user: 'octocat', host: 'github.com', message: null }]
    const getCliStatus = vi.fn(async () => cliAnswers.shift())
    installOxe({ github: { getPullRequestStatus, getCliStatus }, mcpInternal: { getStatus: vi.fn(async () => ({ running: false })) } })
    const view = render(<div><PrStatusBar workspaceId="ws-1" rootPath="/repo" /></div>)
    await advance(0)
    expect(getPullRequestStatus).toHaveBeenLastCalledWith({ workspaceId: 'ws-1', rootPath: '/repo', poll: true })
    expect(view.queryByText(/#42/)).toBeNull()
    expect(PR_PENDING_RETRY_MS).toBeLessThanOrEqual(1_500)
    await advance(PR_PENDING_RETRY_MS)
    expect(getPullRequestStatus).toHaveBeenCalledTimes(2)
    expect(view.queryByText(/#42/)).toBeNull()
    await advance(PR_PENDING_RETRY_MS)
    expect(getPullRequestStatus).toHaveBeenCalledTimes(3)
    expect(view.getByText(/#42/)).toBeTruthy()
    view.unmount()

    const workspace = { id: 'ws-1', rootPath: '/repo', name: 'Repo' } as unknown as Workspace
    const chips = render(<IntegrationsStatusChips workspace={workspace} isActive />)
    await advance(350)
    expect(getCliStatus).toHaveBeenLastCalledWith({ workspaceId: 'ws-1', rootPath: '/repo', poll: true })
    // Pending is not "signed out": the trigger still counts nothing for GitHub, and the chip asks again.
    await advance(1_500)
    expect(getCliStatus).toHaveBeenCalledTimes(2)
    expect(chips.getByTestId('workspace-integrations-trigger').getAttribute('aria-label')).toMatch(/1\/3/)
  })

  it('a pending credits answer keeps the last reading and asks again shortly', async () => {
    const shown: AgentCreditsSnapshot = { ...emptyAgentCredits('claude'), available: true, installed: true, display: { kind: 'weekly', usedPct: 12, resetsAtMs: null }, windows: [{ kind: 'weekly', usedPct: 12, resetsAtMs: null }] }
    const fresh: AgentCreditsSnapshot = { ...shown, display: { kind: 'weekly', usedPct: 30, resetsAtMs: null }, windows: [{ kind: 'weekly', usedPct: 30, resetsAtMs: null }] }
    const answers: AgentCreditsSnapshot[] = [{ ...emptyAgentCredits('claude'), pending: true }, { ...emptyAgentCredits('claude'), pending: true }, fresh]
    const get = vi.fn(async () => answers.shift()!)
    installOxe({ agentCredits: { get } })
    useAgentCreditsStore.setState({ byProvider: { claude: shown }, loading: {} })
    await useAgentCreditsStore.getState().refresh('claude')
    expect(useAgentCreditsStore.getState().byProvider.claude).toBe(shown)
    expect(CREDITS_PENDING_RETRY_MS).toBeLessThanOrEqual(1_500)
    await vi.advanceTimersByTimeAsync(CREDITS_PENDING_RETRY_MS)
    expect(get).toHaveBeenCalledTimes(2)
    expect(useAgentCreditsStore.getState().byProvider.claude).toBe(shown)
    await vi.advanceTimersByTimeAsync(CREDITS_PENDING_RETRY_MS)
    expect(get).toHaveBeenCalledTimes(3)
    expect(useAgentCreditsStore.getState().byProvider.claude?.display?.usedPct).toBe(30)
    await vi.advanceTimersByTimeAsync(10 * CREDITS_PENDING_RETRY_MS)
    expect(get).toHaveBeenCalledTimes(3)
    useAgentCreditsStore.setState({ byProvider: {}, loading: {} })
  })
})
