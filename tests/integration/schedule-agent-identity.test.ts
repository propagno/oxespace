// @vitest-environment node
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { scheduleThreadRunner, type ScheduleThreadService } from '../../electron/main/services/schedules/thread-runner'
import { removeTempDir } from '../helpers/removeTempDir'

vi.mock('../../electron/main/services/schedules/automation-worktree', () => ({
  provisionAutomationWorktree: async (host: { checkout: string }) => ({
    worktreePath: host.checkout, branchName: 'automation/unit', baseSha: 'a'.repeat(40)
  })
}))

it('does not send a scheduled prompt with missing or substituted checkout instructions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'oxe-agent-'))
  const checkout = join(root, 'checkout')
  function seed(dir: string, instructions: string) {
    mkdirSync(join(dir, '.oxe', 'agents'), { recursive: true })
    writeFileSync(join(dir, '.oxe', 'agents', 'qa-example.md'), '---\nname: QA\ndescription: QA\n---\n' + instructions)
  }
  const send = vi.fn()
  const service = {
    create: () => ({ thread: { id: 'fixture' } }), read: () => ({ thread: { configurationRevision: 1 } }),
    command: vi.fn(), configure: vi.fn(), send
  } as unknown as ScheduleThreadService
  const runner = scheduleThreadRunner({
    service: async () => service, context: () => ({ projectId: 'p', rootPath: root }), worktrees: { checkout } as never
  })
  const start = () => runner.start({
    name: 'QA', provider: 'codex', access: 'workspace-write', customAgentId: 'qa-example', prompt: 'sample'
  } as never, { runId: 'run' } as never)
  try {
    seed(root, 'expected')
    mkdirSync(checkout)
    await expect(start()).rejects.toThrow('Scheduled agent')
    seed(checkout, 'altered')
    await expect(start()).rejects.toThrow('Scheduled agent')
    expect(send).not.toHaveBeenCalled()
    seed(checkout, 'expected')
    await start()
    expect(send).toHaveBeenCalledOnce()
  } finally { await removeTempDir(root) }
})
