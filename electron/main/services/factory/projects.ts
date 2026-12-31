import type { FactoryProject } from '../../../../shared/types/factory'
import type { Workspace } from '../../../../shared/types/workspace'
import type { AppDatabase } from '../../db'
import { expandShortRoot } from '../git-common-dir'
import { digest } from './policy'

type Chat = { id: string; name: string; rootPath: string }
const visible = `SELECT id, display_name AS name, root_path AS rootPath FROM thread_projects
  WHERE hidden = 0 AND id NOT LIKE 'oxeagent:%' AND EXISTS (
    SELECT 1 FROM thread_project_contexts c WHERE c.project_id = thread_projects.id
    AND c.root_path = thread_projects.root_path)`

function combine(db: AppDatabase, chat: Chat, code?: Workspace): FactoryProject {
  const chatWorkspaceId = 'thread:' + chat.id
  // Preserve the original storage key when Code is opened after a Chat-only run.
  const persisted = code && db.prepare(`SELECT 1 FROM factory_runs WHERE workspace=? AND root_hash=?
    UNION ALL SELECT 1 FROM factory_templates WHERE workspace=? AND root_hash=? LIMIT 1`)
    .get(chatWorkspaceId, digest(chat.rootPath), chatWorkspaceId, digest(chat.rootPath))
  return { workspaceId: code && !persisted ? code.id : chatWorkspaceId, rootPath: chat.rootPath,
    name: chat.name, chatWorkspaceId, codeId: code?.id }
}

export function factoryProjects(db: AppDatabase, workspaces: Workspace[]): FactoryProject[] {
  const chats = db.prepare(visible + ' ORDER BY display_name COLLATE NOCASE').all() as Chat[]
  const items: FactoryProject[] = []
  const used = new Set<string>()
  const roots = new Map(workspaces.map(w => [w.id, expandShortRoot(w.rootPath)]))
  for (const chat of chats) {
    const matches = workspaces.filter(w => w.rootPath === chat.rootPath || roots.get(w.id) === chat.rootPath)
    if (matches.length > 1) continue
    items.push(combine(db, chat, matches[0]))
    if (matches[0]) used.add(matches[0].id)
  }
  for (const w of workspaces) {
    if (!used.has(w.id)) items.push({ workspaceId: w.id, name: w.name, rootPath: w.rootPath, codeId: w.id })
  }
  return items
}

// Only a registered primary checkout may stand in for Code. Never trust a renderer path.
export function factoryScope(db: AppDatabase | undefined, workspaces: Workspace[], id: string, root?: string) {
  if (!id.startsWith('thread:')) {
    const code = workspaces.find(w => w.id === id)
    if (!code) return
    // Keep an existing exact Code identity. Only a registered Chat project can
    // supply the expanded alias for IPC commands issued from its combined card.
    let rootPath = code.rootPath
    if (root !== undefined && rootPath !== root) return
    if (db && root === undefined) {
      const expanded = expandShortRoot(rootPath)
      if (expanded !== rootPath && db.prepare(visible + ' AND root_path = ?').get(expanded)) rootPath = expanded
    }
    return { workspaceId: id, rootPath, accessCeiling: code.accessCeiling }
  }
  if (!db) return
  const chat = db.prepare(visible + ' AND id = ?').get(id.slice(7)) as Chat | undefined
  if (!chat || (root !== undefined && chat.rootPath !== root)) return
  const matches = workspaces.filter(w => w.rootPath === chat.rootPath || expandShortRoot(w.rootPath) === chat.rootPath)
  if (matches.length > 1) return
  return { ...combine(db, chat, matches[0]), accessCeiling: matches[0]?.accessCeiling }
}
