import { describe, expect, test } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db/index'
import { BackgroundManager } from '../../electron/main/services/background.service'
import { WorkspaceService } from '../../electron/main/services/workspace.service'

describe('BackgroundManager gates', () => {
  test('refuses new jobs during shutdown before persisting or starting a process', () => {
    const db = openInMemoryDatabase()
    try {
      const workspace = new WorkspaceService(db).create({ rootPath: process.cwd(), layoutPreset: 1 })
      const manager = new BackgroundManager(db)
      manager.shutdown()
      manager.shutdown()
      expect(() => manager.start({
        workspaceId: workspace.id, workspaceRootPath: process.cwd(), command: 'echo fixture', confirmed: true
      })).toThrow('shutting down')
      expect(manager.list(workspace.id)).toEqual([])
    } finally { db.close() }
  })

  test('refuses a reviewed directory mismatch before persisting or launching a job', () => {
    const db = openInMemoryDatabase()
    try {
      const workspace = new WorkspaceService(db).create({ rootPath: process.cwd(), layoutPreset: 1 })
      const manager = new BackgroundManager(db)
      expect(() => manager.start({
        workspaceId: workspace.id, workspaceRootPath: process.cwd(), command: 'echo fixture', confirmed: true
      }, { root: process.cwd(), cwd: 'no-longer-the-approved-directory' })).toThrow('working directory has changed')
      expect(manager.list(workspace.id)).toHaveLength(0)
    } finally { db.close() }
  })

  test('requires explicit confirmation before starting a command', async () => {
    const db = openInMemoryDatabase()
    const workspace = new WorkspaceService(db).create({ rootPath: 'C:/repo', layoutPreset: 1 })
    const manager = new BackgroundManager(db)

    expect(() => manager.start({
      workspaceId: workspace.id,
      workspaceRootPath: 'C:/repo',
      command: 'npm test'
    })).toThrow('explicit user confirmation')

    db.close()
  })

  test('reassembles output across process chunks and flushes the final line', async () => {
    const db = openInMemoryDatabase()
    const workspace = new WorkspaceService(db).create({ rootPath: process.cwd(), layoutPreset: 1 })
    const output: string[] = []
    let resolveFinished!: () => void
    const finished = new Promise<void>(resolve => { resolveFinished = resolve })
    const manager = new BackgroundManager(db, {
      emitOutput: event => output.push(event.data),
      emitUpdate: event => { if (event.job.status === 'exited' || event.job.status === 'failed') resolveFinished() }
    })
    expect(manager.idleForClose()).toBe(false)
    manager.init()
    expect(manager.idleForClose()).toBe(true)
    const job = manager.start({
      workspaceId: workspace.id,
      workspaceRootPath: process.cwd(),
      command: 'node -e "process.stdout.write(\'hel\'); setTimeout(() => { process.stdout.write(\'lo\' + String.fromCharCode(10)); process.stdout.write(\'tail\') }, 20)"',
      confirmed: true
    })
    expect(manager.idleForClose()).toBe(false)
    await finished
    expect(manager.idleForClose()).toBe(true)
    expect(manager.list(workspace.id).find(item => item.id === job.id)?.status).toBe('exited')
    expect(output).toEqual(['hello', 'tail'])
    expect(manager.getOutput(job.id).lines).toEqual(['hello', 'tail'])
    db.close()
  })

  test('resolves thread:<projectId> to matching workspaces on the same rootPath for list() and start()', async () => {
    const db = openInMemoryDatabase()
    try {
      const rootPath = process.cwd()
      const workspace = new WorkspaceService(db).create({ rootPath, layoutPreset: 1 })
      db.prepare('INSERT INTO thread_projects (id, identity, root_path, display_name, hidden, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 1, 1)')
        .run('proj-1', 'id-1', rootPath, 'oxespace')
      db.prepare('INSERT INTO thread_project_contexts (project_id, root_path) VALUES (?, ?)')
        .run('proj-1', rootPath)

      let resolveFinished!: () => void
      const finished = new Promise<void>(resolve => { resolveFinished = resolve })
      const manager = new BackgroundManager(db, {
        emitUpdate: event => { if (event.job.status === 'exited' || event.job.status === 'failed') resolveFinished() }
      })

      // Start from OxeCode workspace -> visible from OxeChat thread:<projectId>
      const codeJob = manager.start({
        workspaceId: workspace.id,
        workspaceRootPath: rootPath,
        command: 'node -e "console.log(1)"',
        confirmed: true
      })
      await finished
      expect(manager.list('thread:proj-1').some(j => j.id === codeJob.id)).toBe(true)

      // An unavailable chat folder must not silently run in another directory.
      expect(() => manager.start({
        workspaceId: 'thread:proj-1', workspaceRootPath: rootPath,
        paneRootPath: rootPath + '/missing-chat-folder', command: 'echo unexpected', confirmed: true
      })).toThrow(/conversation directory/)

      // Start directly from OxeChat thread:<projectId> -> does not throw Workspace not found and is visible in both
      let resolveChatFinished!: () => void
      const chatFinished = new Promise<void>(resolve => { resolveChatFinished = resolve })
      const manager2 = new BackgroundManager(db, {
        emitUpdate: event => { if (event.job.status === 'exited' || event.job.status === 'failed') resolveChatFinished() }
      })
      const chatJob = manager2.start({
        workspaceId: 'thread:proj-1',
        workspaceRootPath: rootPath,
        command: 'node -e "console.log(2)"',
        confirmed: true
      })
      await chatFinished
      expect(manager2.list('thread:proj-1').some(j => j.id === chatJob.id)).toBe(true)
      expect(manager2.list(workspace.id).some(j => j.id === chatJob.id)).toBe(true)
    } finally {
      db.close()
    }
  })
})
