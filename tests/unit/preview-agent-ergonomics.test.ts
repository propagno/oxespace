import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PreviewGrants } from '../../electron/main/services/browser-preview/preview-grants'
import { previewDraft } from '../../electron/main/services/approvals/drafts'
import { requesterFor } from '../../electron/main/services/approvals/requester'
import { approvalRequestProblems } from '../../shared/approval-rules'
import { agentMcpArguments, codeAgentMcpLaunch, providerForExecutable } from '../../electron/main/services/agent-launch.service'
import { ensureAntigravityMcpBridge } from '../../electron/main/services/mcp-sync.service'
import { findTool, type ToolContext } from '../../electron/main/mcp-internal/tool-registry'
import { ExecutionRegistry } from '../../electron/main/services/execution-registry'
import { resolveWorkspaceUploadFile, SAFE_PREVIEW_KEYS } from '../../electron/main/services/browser-preview/preview-automation'
import { allocateDownloadPath, isBlockedDownloadExtension, sanitizeDownloadFilename } from '../../electron/main/services/browser-preview-security'

const dirs: string[] = []
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('Web Preview agent ergonomics (v1.6.5)', () => {
  it('1. avoids passing invalid --settings mcpServers to Antigravity CLI and repairs empty ~/.gemini/config/mcp_config.json', async () => {
    expect(providerForExecutable('agy.exe')).toBe('antigravity')
    expect(providerForExecutable('/usr/local/bin/agy')).toBe('antigravity')
    // Antigravity CLI rejects `mcpServers` in `--settings`; it must launch cleanly without it
    expect(agentMcpArguments('antigravity', '/path/oxespace-mcp.cjs')).toEqual([])
    expect(agentMcpArguments('agy', '/path/oxespace-mcp.cjs')).toEqual([])
    const launch = await codeAgentMcpLaunch({ prepare: () => ({ get: () => undefined }) } as never, 'antigravity', '/path/oxespace-mcp.cjs', 'ws-1', ['--model', 'pro'], {})
    expect(launch.args).toEqual(['--model', 'pro'])
    // Must NOT set OXESPACE_PANE_BRIDGE for Antigravity so the global mcp_config.json bridge stays active
    expect(launch.env?.OXESPACE_PANE_BRIDGE).toBeUndefined()

    const fakeHome = tempDir('oxe-agy-home-')
    // No ~/.gemini/config dir → no-op
    expect(ensureAntigravityMcpBridge('/bridge/oxespace-mcp.cjs', fakeHome)).toBe(false)
    mkdirSync(join(fakeHome, '.gemini', 'config'), { recursive: true })
    // Empty (0-byte) mcp_config.json must be treated as {} and populated cleanly
    writeFileSync(join(fakeHome, '.gemini', 'config', 'mcp_config.json'), '', 'utf8')
    expect(ensureAntigravityMcpBridge('/bridge/oxespace-mcp.cjs', fakeHome)).toBe(true)
    const written = JSON.parse(readFileSync(join(fakeHome, '.gemini', 'config', 'mcp_config.json'), 'utf8')) as {
      mcpServers: Record<string, { command: string; args: string[]; env?: unknown }>
    }
    expect(written.mcpServers.oxespace).toEqual({ command: 'node', args: ['/bridge/oxespace-mcp.cjs', '--project-entry'] })
    expect(written.mcpServers.oxespace.env).toBeUndefined()
    // Idempotent second call
    expect(ensureAntigravityMcpBridge('/bridge/oxespace-mcp.cjs', fakeHome)).toBe(false)
  })

  it('7. sanitizes Web Preview download filenames, blocks executables, and allocates collision-free paths', () => {
    expect(sanitizeDownloadFilename('../../evil<video>:1.mp4')).toBe('evil_video_1.mp4')
    expect(sanitizeDownloadFilename('.hidden.mp4')).toBe('hidden.mp4')
    expect(isBlockedDownloadExtension('scene-01.mp4')).toBe(false)
    expect(isBlockedDownloadExtension('export.png')).toBe(false)
    expect(isBlockedDownloadExtension('installer.exe')).toBe(true)
    expect(isBlockedDownloadExtension('script.ps1')).toBe(true)
    expect(isBlockedDownloadExtension('dropper.bat')).toBe(true)

    const dir = tempDir('oxe-downloads-')
    const first = allocateDownloadPath(dir, 'scene.mp4')
    expect(first).toBe(join(dir, 'scene.mp4'))
    writeFileSync(first, 'mp4-1')
    const second = allocateDownloadPath(dir, 'scene.mp4')
    expect(second).toBe(join(dir, 'scene (1).mp4'))
  })

  it('8. accepts click {x, y}, downloads action, and descriptive uploadFile errors in oxespace_preview_interact', async () => {
    const executions = new ExecutionRegistry()
    const env = executions.register({ owner: { kind: 'thread', id: 't2' }, workspaceId: 'thread:p2', cwd: process.cwd() })
    const tool = findTool('oxespace_preview_interact')!
    const run = vi.fn()
      .mockResolvedValueOnce({ sessionId: 's1', tabId: 'tab1', downloads: [{ id: 'd1', filename: 'scene.mp4', savePath: '/dl/scene.mp4', state: 'completed' }] })
      .mockResolvedValueOnce({ sessionId: 's1', tabId: 'tab1', dispatched: true })
      .mockRejectedValueOnce(new Error('No matching <input type="file"> or upload trigger found'))
      .mockRejectedValueOnce(new Error('Coordinates must be within the visible viewport'))

    const ctx = {
      executions,
      executionId: env.OXESPACE_EXECUTION_ID,
      executionToken: env.OXESPACE_EXECUTION_TOKEN,
      workspaceId: 'thread:p2',
      workspaceServ: { get: () => undefined },
      documentation: async () => ({ preview: { run } })
    } as unknown as ToolContext

    const dlRes = await tool.handler({ action: 'downloads' }, ctx)
    expect(dlRes.isError).toBeUndefined()
    expect((dlRes.content[0] as { text: string }).text).toContain('scene.mp4')

    const coordRes = await tool.handler({ action: 'click', x: 120, y: 240, expectedUrl: 'https://flow.google.com/project/1' }, ctx)
    expect(coordRes.isError).toBeUndefined()
    expect(run).toHaveBeenLastCalledWith('thread:p2', expect.objectContaining({ action: 'click', x: 120, y: 240 }), expect.any(Function), expect.anything())

    const readMsg = (res: Awaited<ReturnType<typeof tool.handler>>) =>
      (JSON.parse((res.content[0] as { text: string }).text) as { error: { message: string } }).error.message
    expect(readMsg(await tool.handler({ action: 'uploadFile', selector: 'input[type="file"]', filePath: 'a.png', expectedUrl: 'https://flow.google.com/' }, ctx))).toBe('No matching <input type="file"> or upload trigger found')
    expect(readMsg(await tool.handler({ action: 'click', x: 9999, y: 9999, expectedUrl: 'https://flow.google.com/' }, ctx))).toBe('Coordinates must be within the visible viewport')
  })

  it('4. exposes safe structural preview errors from oxespace_preview_interact without leaking page content', async () => {
    const executions = new ExecutionRegistry()
    const env = executions.register({ owner: { kind: 'thread', id: 't1' }, workspaceId: 'thread:p1', cwd: process.cwd() })
    const tool = findTool('oxespace_preview_interact')!

    const run = vi.fn()
      .mockRejectedValueOnce(new Error('Selector must identify exactly one element'))
      .mockRejectedValueOnce(new Error('Element is obscured'))
      .mockRejectedValueOnce(new Error('Only text inputs or contenteditable elements are supported'))
      .mockRejectedValueOnce(new Error('Unsupported sensitive or disabled input; complete it manually'))
      .mockRejectedValueOnce(new Error('Secret internal stack trace / token=abc123'))

    const ctx = {
      executions,
      executionId: env.OXESPACE_EXECUTION_ID,
      executionToken: env.OXESPACE_EXECUTION_TOKEN,
      workspaceId: 'thread:p1',
      workspaceServ: { get: () => undefined },
      documentation: async () => ({ preview: { run } })
    } as unknown as ToolContext

    const readMsg = (res: Awaited<ReturnType<typeof tool.handler>>) =>
      (JSON.parse((res.content[0] as { text: string }).text) as { error: { message: string } }).error.message

    expect(readMsg(await tool.handler({ action: 'click', selector: '.x', expectedUrl: 'https://a.test/' }, ctx))).toBe('Selector must identify exactly one element')
    expect(readMsg(await tool.handler({ action: 'click', selector: '.x', expectedUrl: 'https://a.test/' }, ctx))).toBe('Element is obscured')
    expect(readMsg(await tool.handler({ action: 'fill', selector: '.x', text: 'hi', expectedUrl: 'https://a.test/' }, ctx))).toBe('Only text inputs or contenteditable elements are supported')
    expect(readMsg(await tool.handler({ action: 'fill', selector: '.x', text: 'hi', expectedUrl: 'https://a.test/' }, ctx))).toBe('Unsupported sensitive or disabled input; complete it manually')
    // Non-whitelisted arbitrary errors remain masked
    expect(readMsg(await tool.handler({ action: 'click', selector: '.x', expectedUrl: 'https://a.test/' }, ctx))).toContain('Preview action failed.')
  })

  it('5. validates safe pressKey list and workspace-confined uploadFile paths (blocking traversal and secrets)', () => {
    expect(Object.keys(SAFE_PREVIEW_KEYS)).toEqual(expect.arrayContaining(['Escape', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Space']))
    expect(SAFE_PREVIEW_KEYS['Control']).toBeUndefined()

    const root = tempDir('oxe-upload-root-')
    const outside = tempDir('oxe-upload-outside-')
    mkdirSync(join(root, 'assets'), { recursive: true })
    writeFileSync(join(root, 'assets', 'hero.png'), 'pngdata')
    writeFileSync(join(root, '.env'), 'SECRET=1')
    writeFileSync(join(outside, 'leak.txt'), 'nope')

    expect(resolveWorkspaceUploadFile(root, 'assets/hero.png').relPath).toBe('assets/hero.png')
    expect(() => resolveWorkspaceUploadFile(root, '.env')).toThrow(/sensitive/i)
    expect(() => resolveWorkspaceUploadFile(root, join(outside, 'leak.txt'))).toThrow(/inside the workspace/i)
    expect(() => resolveWorkspaceUploadFile(root, '../escape.txt')).toThrow(/not found|inside the workspace/i)
  })

  it('6. supports explicit origin-session grant on external sites while keeping A49 single-action default, uploadFile, and navigate strict', async () => {
    const model = new PreviewGrants({ now: () => 2000 })
    const ask = vi.fn<Parameters<PreviewGrants['authorize']>[0]['ask']>()
      .mockResolvedValueOnce('session') // human explicitly picked "Allow on flow.google.com this session"
      .mockResolvedValueOnce(true)      // navigate to another domain still asks
      .mockResolvedValueOnce(true)      // uploadFile still asks even on granted origin

    expect(await model.authorize({ previewSessionId: 'ps-ext', url: 'https://flow.google.com/project/1', action: 'click', ask })).toBe(true)
    expect(await model.authorize({ previewSessionId: 'ps-ext', url: 'https://flow.google.com/project/1', action: 'fill', ask })).toBe(true)
    expect(await model.authorize({ previewSessionId: 'ps-ext', url: 'https://flow.google.com/project/1', action: 'pressKey', ask })).toBe(true)
    expect(ask).toHaveBeenCalledTimes(1)

    // Navigating away to another external origin STILL asks
    expect(await model.authorize({ previewSessionId: 'ps-ext', url: 'https://flow.google.com/project/1', action: 'navigate', target: 'https://other.example/', ask })).toBe(true)
    expect(ask).toHaveBeenCalledTimes(2)

    // uploadFile ALWAYS asks per file even on granted origin
    expect(await model.authorize({ previewSessionId: 'ps-ext', url: 'https://flow.google.com/project/1', action: 'uploadFile', ask })).toBe(true)
    expect(ask).toHaveBeenCalledTimes(3)

    // previewDraft with allowOriginSession satisfies every approvalCenter rule
    const draft = previewDraft({ requester: requesterFor({ kind: 'pane', id: 'p1' }), action: 'click', page: 'https://flow.google.com/', text: 'e1', allowOriginSession: 'flow.google.com' })
    expect(draft.options.map(o => o.id)).toEqual(['deny', 'allow-once', 'allow-origin-session'])
    const problems = approvalRequestProblems({
      schemaVersion: 1, id: 'r1', generation: 1, ...draft,
      agentText: { text: draft.text, untrusted: true, length: draft.text.length, truncated: false },
      allowDelayMs: 0, enterDisabled: false, createdAt: 1000, expiresAt: 60000, ackRequired: true
    })
    expect(problems).toEqual([])
  })
})
