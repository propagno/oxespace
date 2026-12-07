import { useEffect, useState } from 'react'
import { listFilesCached } from '../../lib/fileListCache'
import { useWorkspaceStore } from '../../store/workspace.store'

export interface DetectedSqliteDb {
  name: string
  relativePath: string
  fullPath: string
}

const SQLITE_EXT = /\.(sqlite3?|db)$/i

/** Scans the active workspace via the shared file-list cache for local SQLite databases (.sqlite / .db). */
export function useWorkspaceSqliteFiles(active = true): DetectedSqliteDb[] {
  const activeWorkspace = useWorkspaceStore(state => {
    const found = state.workspaces.find(w => w.id === state.activeWorkspaceId)
    return found ?? state.workspaces[0] ?? null
  })
  const [files, setFiles] = useState<DetectedSqliteDb[]>([])

  useEffect(() => {
    if (!active || !activeWorkspace?.rootPath) {
      setFiles([])
      return
    }
    let alive = true
    const root = activeWorkspace.rootPath.replace(/[\\/]+$/, '')
    const sep = root.includes('\\') ? '\\' : '/'
    void listFilesCached({ workspaceId: activeWorkspace.id, rootPath: activeWorkspace.rootPath })
      .then(list => {
        if (!alive || !list) return
        const found = list
          .filter(rel => SQLITE_EXT.test(rel) && !/(^|[\\/])(node_modules|\.git|dist)[\\/]/i.test(rel))
          .slice(0, 8)
          .map(rel => {
            const clean = rel.replace(/^\.[\\/]/, '')
            const name = clean.split(/[\\/]/).pop() ?? clean
            return { name, relativePath: clean, fullPath: `${root}${sep}${clean.replace(/[\\/]/g, sep)}` }
          })
        setFiles(found)
      })
      .catch(() => { if (alive) setFiles([]) })
    return () => { alive = false }
  }, [active, activeWorkspace?.id, activeWorkspace?.rootPath])

  return files
}
