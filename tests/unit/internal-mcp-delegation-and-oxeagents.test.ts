import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findTool, type ToolContext } from '../../electron/main/mcp-internal/tool-registry'
import { OxeAgentsService } from '../../electron/main/services/conversation/oxe-agents.service'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { createOxeApi, type PreloadIpc } from '../../electron/preload/api'
import type { DelegationCreateDraft } from '../../shared/types/delegation'
import { IPC_CHANNELS } from '../../shared/types/ipc'
import type { OxeAgentOpenRequest } from '../../shared/types/oxe-agents'

function parseResult<T = unknown>(result: { content: Array<{ type: string; text?: string }>; isError?: boolean }): T {
  const text = result.content[0]?.text ?? '{}'
  return JSON.parse(text) as T
}

function makeBaseCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    workspaceId: 'ws-origin',
    workspaceServ: {} as never,
    github: {} as never,
    background: {} as never,
    fileSystem: {} as never,
    webPreview: {} as never,
    worktree: {} as never,
    ...overrides
  }
}

describe('Internal MCP tools: OxeAgents & Delegation Open', () => {
  let tempRoot: string
  let oxeAgents: OxeAgentsService

  beforeEach(() => {
    tempRoot = mkdtempSync(join(tmpdir(), 'oxe-mcp-agents-'))
    oxeAgents = new OxeAgentsService({ rootDir: tempRoot })
  })

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true })
  })

  describe('oxespace_oxeagents (read-only)', () => {
    it('lists summarized personal agents and gets full record by slug, id, or case-insensitive name', async () => {
      const created = oxeAgents.create({
        slug: 'morning-triage',
        name: 'Morning Triage',
        role: 'Daily inbox & PR helper',
        brief: 'Summarize urgent PRs and calendar items.',
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        accountId: 'acc-1',
        mode: 'plan',
        defaultWorkspaceId: 'ws-main',
        face: { shape: 'caju', color: '#FF6B35', eyeStyle: 'focused' },
        aboutYou: 'Prefers concise Portuguese summaries.',
        notes: ['Always flag security PRs first']
      })
      oxeAgents.saveSkill(created.slug, {
        slug: 'pr-triage',
        name: 'PR Triage',
        description: 'Prioritize open PRs by risk',
        body: 'Check CI status and security labels first.',
        enabled: true
      })

      const tool = findTool('oxespace_oxeagents')
      expect(tool).not.toBeNull()
      expect(tool!.requiresWorkspace).toBe(false)

      const ctx = makeBaseCtx({ oxeAgents })
      const listed = parseResult<Array<Record<string, unknown>>>(await tool!.handler({ action: 'list' }, ctx))
      expect(listed).toHaveLength(1)
      expect(listed[0]).toMatchObject({
        id: created.id,
        slug: 'morning-triage',
        name: 'Morning Triage',
        role: 'Daily inbox & PR helper',
        brief: 'Summarize urgent PRs and calendar items.',
        provider: 'claude',
        model: 'claude-sonnet-4-6',
        accountId: 'acc-1',
        mode: 'plan',
        defaultWorkspaceId: 'ws-main',
        memoryCount: 1,
        skillsCount: 1
      })

      const bySlug = parseResult<Record<string, unknown>>(await tool!.handler({ action: 'get', slug: 'morning-triage' }, ctx))
      expect(bySlug.slug).toBe('morning-triage')
      expect((bySlug.memory as { notes: string[]; aboutYou: string }).notes).toEqual(['Always flag security PRs first'])
      expect((bySlug.skills as Array<{ slug: string; body: string }>)[0]).toMatchObject({
        slug: 'pr-triage',
        body: 'Check CI status and security labels first.'
      })

      const byName = parseResult<Record<string, unknown>>(await tool!.handler({ action: 'get', idOrSlug: 'MORNING TRIAGE' }, ctx))
      expect(byName.id).toBe(created.id)

      await expect(tool!.handler({ action: 'get', slug: 'does-not-exist' }, ctx)).rejects.toThrow('OxeAgent not found')
    })
  })

  describe('oxespace_oxeagent_open', () => {
    it('creates a new agent with full config, notes, and skills, and triggers openOxeAgent with prompt & autoSend', async () => {
      const openOxeAgent = vi.fn<(req: OxeAgentOpenRequest) => void>()
      const tool = findTool('oxespace_oxeagent_open')
      expect(tool).not.toBeNull()

      const ctx = makeBaseCtx({ oxeAgents, openOxeAgent })
      const res = parseResult<{ opened: boolean; created: boolean; updated: boolean; agent: Record<string, unknown> }>(
        await tool!.handler({
          slug: 'release-captain',
          name: 'Release Captain',
          role: 'Release checklist orchestrator',
          brief: 'Verify changelog, version bump, and smoke checks before shipping.',
          provider: 'codex',
          model: 'gpt-5-codex',
          mode: 'agent',
          face: { shape: 'caranguejo', color: '#E63946', eyeStyle: 'cheerful' },
          aboutYou: 'Releases happen on Fridays.',
          notes: ['Never publish without green typecheck', 'Tag with vX.Y.Z'],
          skills: [
            {
              slug: 'release-check',
              name: 'Release Check',
              description: 'Verify build and tests',
              body: 'Run npm run typecheck and vitest.',
              enabled: true
            }
          ],
          initialPrompt: 'Prepare release checklist for v1.6.0',
          autoSend: true
        }, ctx)
      )

      expect(res.opened).toBe(true)
      expect(res.created).toBe(true)
      expect(res.updated).toBe(false)
      expect(res.agent).toMatchObject({
        slug: 'release-captain',
        name: 'Release Captain',
        provider: 'codex',
        model: 'gpt-5-codex',
        mode: 'agent',
        brief: 'Verify changelog, version bump, and smoke checks before shipping.',
        memoryCount: 2,
        skillsCount: 1
      })

      expect(openOxeAgent).toHaveBeenCalledTimes(1)
      expect(openOxeAgent).toHaveBeenCalledWith({
        slug: 'release-captain',
        initialPrompt: 'Prepare release checklist for v1.6.0',
        autoSend: true
      })

      const stored = oxeAgents.get('release-captain')!
      expect(stored.memory.aboutYou.trim()).toBe('Releases happen on Fridays.')
      expect(stored.memory.notes).toEqual(['Never publish without green typecheck', 'Tag with vX.Y.Z'])
      expect(stored.skills[0]).toMatchObject({
        slug: 'release-check',
        name: 'Release Check',
        body: 'Run npm run typecheck and vitest.'
      })
    })

    it('opens existing agent, updates config/notes/skills without duplicating notes, and respects open:false and createIfMissing:false', async () => {
      oxeAgents.create({
        slug: 'code-reviewer',
        name: 'Code Reviewer',
        brief: 'Initial brief',
        provider: 'claude',
        notes: ['Keep diffs small']
      })

      const openOxeAgent = vi.fn<(req: OxeAgentOpenRequest) => void>()
      const tool = findTool('oxespace_oxeagent_open')!
      const ctx = makeBaseCtx({ oxeAgents, openOxeAgent })

      // Open existing without changes -> openSettings
      const openOnly = parseResult<{ opened: boolean; created: boolean; updated: boolean; agent: Record<string, unknown> }>(
        await tool.handler({ slug: 'code-reviewer', openSettings: true }, ctx)
      )
      expect(openOnly).toMatchObject({ opened: true, created: false, updated: false })
      expect(openOxeAgent).toHaveBeenLastCalledWith({ slug: 'code-reviewer', openSettings: true })

      // Update existing with open: false -> should not trigger openOxeAgent
      openOxeAgent.mockClear()
      const updated = parseResult<{ opened: boolean; created: boolean; updated: boolean; agent: Record<string, unknown> }>(
        await tool.handler({
          slug: 'code-reviewer',
          brief: 'Updated strict reviewer brief',
          provider: 'antigravity',
          model: 'gemini-2.5-pro',
          notes: ['Keep diffs small', 'Check bundle budgets'],
          aboutYou: 'TypeScript strict mode.',
          skills: [{ name: 'Bundle Check', description: 'Check entry size', body: 'Inspect dist sizes.' }],
          open: false
        }, ctx)
      )
      expect(updated).toMatchObject({ opened: false, created: false, updated: true })
      expect(updated.agent).toMatchObject({
        slug: 'code-reviewer',
        provider: 'antigravity',
        model: 'gemini-2.5-pro',
        brief: 'Updated strict reviewer brief',
        memoryCount: 2,
        skillsCount: 1
      })
      expect(openOxeAgent).not.toHaveBeenCalled()

      // createIfMissing: false fails cleanly when missing
      await expect(
        tool.handler({ slug: 'missing-agent', name: 'Missing', createIfMissing: false }, ctx)
      ).rejects.toThrow('OxeAgent not found')
    })
  })

  describe('oxespace_delegation_open & oxespace_delegate_task provider fallback', () => {
    it('resolves provider to agentProfileId, runs preflight, and triggers openDelegationCreateDialog with exact draft', async () => {
      const executions = new ExecutionRegistry()
      const env = executions.register({ owner: { kind: 'thread', id: 'thread-origin-1' }, workspaceId: 'ws-origin', cwd: tempRoot })
      const preflightResult = {
        targetWorkspaceId: 'ws-origin',
        targetName: 'Origin Repo',
        baseSha: 'abc123def456',
        checkout: {
          strategy: 'create',
          branch: 'feat/mcp-delegation-open',
          baseRef: 'origin/main',
          baseSha: 'abc123def456',
          path: join(tempRoot, '.worktrees', 'feat-mcp'),
          createBranch: true,
          reuseExistingWorktree: false,
          fetchBase: false,
          resolvedAt: Date.now()
        },
        ready: true,
        reason: null,
        effects: ['create isolated destination worktree']
      }
      const preflight = vi.fn().mockResolvedValue(preflightResult)
      const create = vi.fn().mockResolvedValue({ id: 'del-1' })
      const targets = vi.fn().mockReturnValue([
        { workspaceId: 'ws-target-2', name: 'Other Repo', rootPath: join(tempRoot, 'other-repo'), expiresAt: Date.now() + 60_000, allowEvidence: true }
      ])
      const openDelegationCreateDialog = vi.fn<(draft: DelegationCreateDraft) => void>()

      const ctx = makeBaseCtx({
        workspaceId: 'ws-origin',
        executions,
        executionId: env.OXESPACE_EXECUTION_ID,
        executionToken: env.OXESPACE_EXECUTION_TOKEN,
        delegation: { preflight, create, coordinator: { targets } } as never,
        delegationAgents: () => [
          { agentProfileId: 'builtin-claude', name: 'Claude', provider: 'claude', supported: true },
          { agentProfileId: 'builtin-codex', name: 'Codex', provider: 'codex', supported: true },
          { agentProfileId: 'builtin-antigravity', name: 'Antigravity', provider: 'antigravity', supported: true }
        ],
        openDelegationCreateDialog
      })

      const openTool = findTool('oxespace_delegation_open')
      expect(openTool).not.toBeNull()

      const branchIntent = {
        strategy: 'create' as const,
        name: 'feat/mcp-delegation-open',
        baseRef: 'origin/main',
        fetchBase: true
      }

      const result = parseResult<{ opened: boolean; draft: DelegationCreateDraft; preflight: typeof preflightResult }>(
        await openTool!.handler({
          provider: 'codex',
          objective: 'Implement MCP delegation launcher',
          handoff: 'Wire push IPC and pre-fill DelegationCreateDialog.',
          acceptance: 'Unit tests and typecheck pass.',
          surface: 'thread',
          mode: 'isolated-change',
          branchIntent,
          evidenceFiles: ['electron/main/mcp-internal/delegation-tools.ts'],
          sourceThreadIds: ['11111111-1111-4111-8111-111111111111']
        }, ctx)
      )

      expect(preflight).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: 'ws-origin' }),
        { objective: 'Implement MCP delegation launcher', branchIntent }
      )
      expect(result.opened).toBe(true)
      expect(result.preflight).toEqual(preflightResult)
      expect(openDelegationCreateDialog).toHaveBeenCalledTimes(1)
      expect(openDelegationCreateDialog).toHaveBeenCalledWith({
        workspaceId: 'ws-origin',
        targetWorkspaceId: 'ws-origin',
        agentProfileId: 'builtin-codex',
        provider: 'codex',
        objective: 'Implement MCP delegation launcher',
        handoff: 'Wire push IPC and pre-fill DelegationCreateDialog.',
        acceptance: 'Unit tests and typecheck pass.',
        surface: 'thread',
        mode: 'isolated-change',
        branchIntent,
        evidenceFiles: ['electron/main/mcp-internal/delegation-tools.ts'],
        sourceThreadIds: ['11111111-1111-4111-8111-111111111111'],
        origin: { kind: 'thread', id: 'thread-origin-1' }
      })

      // Resolves targetPath via coordinator.targets when targetWorkspaceId is omitted
      preflight.mockClear()
      await openTool!.handler({
        targetPath: join(tempRoot, 'other-repo'),
        objective: 'Cross-repo task'
      }, ctx)
      expect(preflight).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ targetWorkspaceId: 'ws-target-2', objective: 'Cross-repo task' })
      )

      // Rejects unauthorized targetPath
      await expect(
        openTool!.handler({ targetPath: join(tempRoot, 'unapproved-repo'), objective: 'Nope' }, ctx)
      ).rejects.toThrow('not an authorized delegation destination')

      // oxespace_delegate_task resolves provider fallback cleanly
      const delegateTool = findTool('oxespace_delegate_task')!
      await delegateTool.handler({
        key: 'task-key-1',
        provider: 'antigravity',
        objective: 'Run audit',
        handoff: 'Audit files.',
        acceptance: 'Report generated.'
      }, ctx)
      expect(create).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          key: 'task-key-1',
          agentProfileId: 'builtin-antigravity',
          objective: 'Run audit'
        })
      )
      // Does not leak raw provider field into DelegationInput
      expect((create.mock.calls[0][1] as Record<string, unknown>).provider).toBeUndefined()
    })
  })

  describe('Preload push IPC listeners', () => {
    it('subscribes and unsubscribes delegation.onOpenCreateDialog and oxeAgents.onOpenAgent', () => {
      const listeners = new Map<string, Set<(event: unknown, payload: unknown) => void>>()
      const ipc: PreloadIpc = {
        invoke: vi.fn().mockResolvedValue(undefined),
        on: vi.fn((channel, cb) => {
          const set = listeners.get(channel) ?? new Set()
          set.add(cb as (event: unknown, payload: unknown) => void)
          listeners.set(channel, set)
        }),
        removeListener: vi.fn((channel, cb) => {
          listeners.get(channel)?.delete(cb as (event: unknown, payload: unknown) => void)
        })
      }

      const api = createOxeApi(ipc)
      const receivedDrafts: DelegationCreateDraft[] = []
      const offDelegation = api.delegation.onOpenCreateDialog!(draft => receivedDrafts.push(draft))
      for (const cb of listeners.get(IPC_CHANNELS.delegation.onOpenCreateDialog) ?? []) {
        cb({}, { objective: 'Test objective', provider: 'codex' })
      }
      expect(receivedDrafts).toEqual([{ objective: 'Test objective', provider: 'codex' }])
      offDelegation()
      expect(listeners.get(IPC_CHANNELS.delegation.onOpenCreateDialog)?.size ?? 0).toBe(0)

      const receivedAgents: OxeAgentOpenRequest[] = []
      const offAgent = api.oxeAgents!.onOpenAgent!(req => receivedAgents.push(req))
      for (const cb of listeners.get(IPC_CHANNELS.oxeAgents.onOpenAgent) ?? []) {
        cb({}, { slug: 'release-captain', initialPrompt: 'Hi', autoSend: false })
      }
      expect(receivedAgents).toEqual([{ slug: 'release-captain', initialPrompt: 'Hi', autoSend: false }])
      offAgent()
      expect(listeners.get(IPC_CHANNELS.oxeAgents.onOpenAgent)?.size ?? 0).toBe(0)
    })
  })
})
