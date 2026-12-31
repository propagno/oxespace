// @vitest-environment node
import { expect, test } from 'vitest'
import { openInMemoryDatabase } from '../../electron/main/db'
import { factoryProjects, factoryScope } from '../../electron/main/services/factory/projects'
import { digest } from '../../electron/main/services/factory/policy'
import type { Workspace } from '../../shared/types/workspace'

test('Factory resolves visible Chat roots, preserves existing keys and respects Code ceilings', () => {
  const db = openInMemoryDatabase()
  try {
    const code = { id: 'code', name: 'Editor', rootPath: 'repo', accessCeiling: 'read-only' } as Workspace
    const register = (id: string, path: string, hidden = 0) => {
      db.prepare(`INSERT INTO thread_projects(id,identity,root_path,display_name,hidden,created_at,updated_at)
        VALUES (?,?,?,?,?,1,1)`).run(id, id, path, 'Chat ' + id, hidden)
      db.prepare('INSERT INTO thread_project_contexts(project_id, root_path) VALUES (?,?)').run(id, path)
    }
    register('a', 'repo')
    register('b', 'other')
    register('hidden', 'private', 1)
    register('oxeagent:one', 'personal')
    expect(factoryProjects(db, []).map(p => p.workspaceId)).toEqual(['thread:a','thread:b'])
    expect(factoryScope(db, [], 'thread:hidden')).toBeUndefined()
    expect(factoryScope(db, [], 'thread:oxeagent:one')).toBeUndefined()
    expect(factoryScope(db, [], 'thread:unknown')).toBeUndefined()
    expect(factoryScope(db, [code], 'thread:b', 'repo')).toBeUndefined()
    expect(factoryScope(db, [code], 'thread:a', 'other')).toBeUndefined()
    expect(factoryScope(db, [code, { ...code, id: 'duplicate' }], 'thread:a')).toBeUndefined()
    expect(factoryProjects(db, [code])).toMatchObject([
      { workspaceId: 'code', name: 'Chat a' }, { workspaceId: 'thread:b', name: 'Chat b' }
    ])
    db.prepare('INSERT INTO factory_templates VALUES (?, ?, ?, ?)').run('thread:a', digest('repo'), 'draft', '{}')
    expect(factoryScope(db, [code], 'thread:a', 'repo')).toMatchObject({ workspaceId: 'thread:a', accessCeiling: 'read-only' })
    expect(factoryProjects(db, [code]).map(p => p.workspaceId)).toEqual(['thread:a', 'thread:b'])
    db.prepare("UPDATE thread_projects SET hidden=1 WHERE id='a'").run()
    expect(factoryScope(db, [code], 'thread:a', 'repo')).toBeUndefined()
    expect(factoryScope(db, [code], 'code', 'repo')?.workspaceId).toBe('code')
  } finally { db.close() }
})
