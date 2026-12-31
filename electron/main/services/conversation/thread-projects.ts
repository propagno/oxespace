import { basename } from 'node:path'
import { realpath } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { AppDatabase } from '../../db'
import type { ThreadProjectCatalog, ThreadProjectSummary } from '../../../../shared/types/thread'
import { projectIdentity } from '../project-identity'
import { firstPolicyRead, prefetchFirstPolicyRead } from '../policy/first-read'
import { staysLocal } from '../git-common-dir'

interface ProjectRow { id: string; identity: string; root_path: string; display_name: string; hidden: number }
interface ContextRow { project_id: string; root_path: string }

/** Persistent Thread directory registry. Code workspaces are never consulted. */
export class ThreadProjectService {
  constructor(private readonly db: AppDatabase) {}

  catalog(): ThreadProjectCatalog {
    const rows = this.db.prepare("SELECT id, identity, root_path, display_name, hidden FROM thread_projects WHERE id NOT LIKE 'oxeagent:%' ORDER BY display_name COLLATE NOCASE").all() as ProjectRow[]
    const contexts = this.db.prepare("SELECT project_id, root_path FROM thread_project_contexts WHERE project_id NOT LIKE 'oxeagent:%'").all() as ContextRow[]
    const projects: ThreadProjectSummary[] = rows.map(row => ({
      projectId: row.id, displayName: row.display_name, identityLabel: row.identity,
      hidden: !!row.hidden,
      contexts: contexts.filter(context => context.project_id === row.id).map(context => ({ rootPath: context.root_path, label: basename(context.root_path) }))
    }))
    return { projects, unavailable: rows.filter(row => !existsSync(row.root_path)).map(row => row.id) }
  }

  /** Registers an internal hidden home for a standalone OxeAgent (~/.oxespace/agents/<slug>), never listed in OxeChat projects. */
  ensureOxeAgentProject(slug: string, homePath: string, displayName: string): { projectId: string; rootPath: string } {
    const projectId = `oxeagent:${slug}`
    const now = Date.now()
    this.db.transaction(() => {
      this.db.prepare(`INSERT INTO thread_projects (id, identity, root_path, display_name, hidden, created_at, updated_at)
        VALUES (?, ?, ?, ?, 1, ?, ?) ON CONFLICT(id) DO UPDATE SET root_path=excluded.root_path, display_name=excluded.display_name, hidden=1, updated_at=excluded.updated_at`)
        .run(projectId, projectId, homePath, displayName || slug, now, now)
      this.db.prepare('INSERT OR IGNORE INTO thread_project_contexts (project_id, root_path) VALUES (?, ?)').run(projectId, homePath)
    })()
    return { projectId, rootPath: homePath }
  }

  async add(rootPath: string): Promise<ThreadProjectSummary> {
    const canonical = await realpath(rootPath)
    await prefetchFirstPolicyRead(canonical)
    const identity = await projectIdentity(canonical)
    const existing = this.db.prepare('SELECT id FROM thread_projects WHERE identity = ?').get(identity) as { id: string } | undefined
    const projectId = existing?.id ?? randomUUID()
    const now = Date.now()
    this.db.transaction(() => {
      this.db.prepare(`INSERT INTO thread_projects (id, identity, root_path, display_name, hidden, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, ?, ?) ON CONFLICT(id) DO UPDATE SET hidden=0, updated_at=excluded.updated_at`)
        .run(projectId, identity, canonical, basename(canonical), now, now)
      this.db.prepare('INSERT OR IGNORE INTO thread_project_contexts (project_id, root_path) VALUES (?, ?)').run(projectId, canonical)
    })()
    // B7.4: the project's policy is read before any conversation of it starts.
    firstPolicyRead(canonical)
    return this.catalog().projects.find(project => project.projectId === projectId)!
  }

  context(projectId: string, rootPath?: string): { projectId: string; rootPath: string } {
    if (projectId.startsWith('oxeagent:')) {
      const slug = projectId.slice('oxeagent:'.length)
      const row = this.db.prepare('SELECT id, root_path FROM thread_projects WHERE id = ?').get(projectId) as { id: string; root_path: string } | undefined
      if (!row && rootPath && existsSync(rootPath)) {
        return this.ensureOxeAgentProject(slug, rootPath, slug)
      }
      if (!row) throw Error('OxeAgent project is unavailable.')
      const selected = rootPath === undefined ? row.root_path : (this.registeredRoot(projectId, rootPath) ?? (existsSync(rootPath) ? this.ensureOxeAgentProject(slug, rootPath, slug).rootPath : null))
      if (!selected || !existsSync(selected)) throw Error('OxeAgent directory is unavailable.')
      return { projectId, rootPath: selected }
    }
    const row = this.db.prepare('SELECT id, root_path FROM thread_projects WHERE id = ? AND hidden = 0').get(projectId) as { id: string; root_path: string } | undefined
    if (!row) throw Error('Chat project is unavailable. Restore or add the project first.')
    const selected = rootPath === undefined ? row.root_path : this.registeredRoot(projectId, rootPath)
    if (!selected) throw Error('Directory does not belong to this Thread project')
    if (!existsSync(selected)) throw Error('Project directory is unavailable. Relink the project before starting a conversation.')
    return { projectId, rootPath: selected }
  }

  /**
   * The registered spelling of `rootPath` for this project, or null. Roots are stored as their real path (`add`,
   * `relink`), so another spelling of the same folder (a Windows 8.3 name like `RUNNER~1`, a link in the path) is
   * resolved with the native realpath, which expands both, and looked up again. A UNC or device path is never resolved
   * here: it would touch the network for a path the window sent; it matches only as stored.
   */
  private registeredRoot(projectId: string, rootPath: string): string | null {
    const registered = (path: string) => !!this.db.prepare('SELECT 1 FROM thread_project_contexts WHERE project_id = ? AND root_path = ?').get(projectId, path)
    if (registered(rootPath)) return rootPath
    // A link inside the path may lead to a share: realpath would follow it to the network (BACKEND #524).
    if (/^[\\/]{2}/.test(rootPath) || !staysLocal(rootPath)) return null
    let canonical: string
    try { canonical = realpathSync.native(rootPath) } catch { return null }
    return canonical !== rootPath && registered(canonical) ? canonical : null
  }

  /** Registers another checkout of the project (a worktree created for a conversation). */
  addContext(projectId: string, rootPath: string): void {
    if (!this.db.prepare('SELECT 1 FROM thread_projects WHERE id = ?').get(projectId)) throw Error('Chat project not found')
    this.db.prepare('INSERT OR IGNORE INTO thread_project_contexts (project_id, root_path) VALUES (?, ?)').run(projectId, rootPath)
  }

  /** Drops a registered checkout; the project's own root is never removed this way. */
  removeContext(projectId: string, rootPath: string): void {
    this.db.prepare('DELETE FROM thread_project_contexts WHERE project_id = ? AND root_path = ? AND root_path <> (SELECT root_path FROM thread_projects WHERE id = ?)').run(projectId, rootPath, projectId)
  }

  setHidden(projectId: string, hidden: boolean): void {
    const result = this.db.prepare('UPDATE thread_projects SET hidden = ?, updated_at = ? WHERE id = ?').run(hidden ? 1 : 0, Date.now(), projectId)
    if (!result.changes) throw Error('Chat project not found')
  }

  async relink(projectId: string, rootPath: string): Promise<ThreadProjectSummary> {
    const canonical = await realpath(rootPath)
    await prefetchFirstPolicyRead(canonical)
    const identity = await projectIdentity(canonical)
    const current = this.db.prepare('SELECT identity, root_path FROM thread_projects WHERE id = ?').get(projectId) as { identity: string; root_path: string } | undefined
    if (!current) throw Error('Chat project not found')
    if (existsSync(current.root_path) && identity !== current.identity) throw Error('Choose a directory from the same project')
    const owner = this.db.prepare('SELECT id FROM thread_projects WHERE identity = ? AND id <> ?').get(identity, projectId) as { id: string } | undefined
    if (owner) throw Error('This directory belongs to another Chat project')
    const now = Date.now()
    this.db.transaction(() => {
      this.db.prepare('UPDATE thread_projects SET identity = ?, root_path = ?, display_name = ?, hidden = 0, updated_at = ? WHERE id = ?')
        .run(identity, canonical, basename(canonical), now, projectId)
      this.db.prepare('INSERT OR IGNORE INTO thread_project_contexts (project_id, root_path) VALUES (?, ?)').run(projectId, canonical)
      if (canonical !== current.root_path) this.db.prepare('DELETE FROM thread_project_contexts WHERE project_id = ? AND root_path = ?').run(projectId, current.root_path)
      this.db.prepare(`UPDATE conversation_threads SET data_json = json_set(data_json, '$.rootPath', ?) WHERE thread_project_id = ? AND json_extract(data_json, '$.rootPath') = ?`)
        .run(canonical, projectId, current.root_path)
    })()
    firstPolicyRead(canonical)
    return this.catalog().projects.find(project => project.projectId === projectId)!
  }
}

export function threadProjectCatalog(db: AppDatabase): ThreadProjectCatalog {
  return new ThreadProjectService(db).catalog()
}
