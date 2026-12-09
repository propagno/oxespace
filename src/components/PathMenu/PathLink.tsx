import { createContext, lazy, Suspense, useContext, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { parseProjectPath, type ProjectPath } from '../../lib/projectPath'
import { detectMediaKind, fileBasename, getMediaBridge, type MediaKind } from '../Media/mediaTypes'
import { withPathBreaks } from './pathBreaks'
import { usePathMenu } from './usePathMenu'

const MediaLightbox = lazy(() => import('../Media/MediaLightbox').then(m => ({ default: m.MediaLightbox })))

/** The project a piece of text belongs to, and how a path of it opens in OXESpace (F33 §3: agent text). */
export interface PathScope {
  workspaceId: string
  rootPath: string
  /**
   * Every root a path of this text may be under, most specific first (T70: a conversation's worktree, then its
   * project root). An absolute path links when it is under any of them. Absent: `rootPath` alone.
   */
  roots?: string[]
  /** `text` is the code as written, so the owner can look for a relative path where the agent worked (T70). */
  openInOxespace(path: ProjectPath, text: string): void
}

export const PathScopeContext = createContext<PathScope | null>(null)

/** Inside a fenced block or a link: code there is never a path link (only plain inline `code` is). */
export const InCodeBlockContext = createContext(false)

/**
 * Inline `code` that names a project file, with an optional `:line[:col]`, becomes a link-styled code span: a click
 * opens it in OXESpace's editor at the line, right click or Shift+F10 opens the path menu. Anything else, and any
 * code outside a project, stays plain code.
 */
export function InlineCode({ children, className }: { children?: ReactNode; className?: string }): ReactElement {
  const scope = useContext(PathScopeContext)
  const inBlock = useContext(InCodeBlockContext)
  const text = typeof children === 'string' ? children : Array.isArray(children) && children.every(part => typeof part === 'string') ? children.join('') : null
  let match: { root: string; path: ProjectPath } | null = null
  if (scope && !inBlock && text) {
    for (const root of scope.roots?.length ? scope.roots : [scope.rootPath]) {
      const path = parseProjectPath(text, root)
      if (path) { match = { root, path }; break }
    }
  }
  if (!scope || !match) return <code className={className}>{text !== null ? withPathBreaks(text) : children}</code>
  return <PathCode scope={scope} root={match.root} path={match.path} text={text!} />
}

function PathCode({ scope, root, path, text }: { scope: PathScope; root: string; path: ProjectPath; text: string }): ReactElement {
  const { t } = useTranslation('common')
  const display = text.trim()
  const [lightbox, setLightbox] = useState<{ kind: MediaKind; mediaUrl: string; name: string; fullPath: string; sizeBytes?: number } | null>(null)
  const { menu, onContextMenu } = usePathMenu({ workspaceId: scope.workspaceId, rootPath: root, relativePath: path.relativePath, line: path.line, column: path.column }, { openInOxespace: () => scope.openInOxespace(path, text) })
  const handleClick = async (): Promise<void> => {
    const cleanTarget = display.replace(/:\d+(?::\d+)?$/, '')
    const mediaKind = detectMediaKind(cleanTarget)
    const mediaBridge = mediaKind ? getMediaBridge() : undefined
    if (mediaKind && mediaBridge?.resolve) {
      const resolved = await mediaBridge.resolve({ target: cleanTarget, workspaceId: scope.workspaceId }).catch(() => null)
      if (resolved?.ok && resolved.mediaUrl && resolved.fullPath) {
        setLightbox({
          kind: mediaKind,
          mediaUrl: resolved.mediaUrl,
          name: resolved.name || fileBasename(resolved.fullPath),
          fullPath: resolved.fullPath,
          sizeBytes: resolved.sizeBytes
        })
        return
      }
    }
    scope.openInOxespace(path, text)
  }
  return <>
    <button type="button" className="path-link" onClick={() => { void handleClick() }} onContextMenu={onContextMenu}
      aria-label={path.line ? t('openIn.pathLink', { path: path.relativePath, line: path.line }) : path.relativePath}>
      <code>{withPathBreaks(display)}</code>
    </button>
    {menu}
    {lightbox && (
      <Suspense fallback={null}>
        <MediaLightbox
          kind={lightbox.kind}
          mediaUrl={lightbox.mediaUrl}
          name={lightbox.name}
          fullPath={lightbox.fullPath}
          sizeBytes={lightbox.sizeBytes}
          onClose={() => setLightbox(null)}
        />
      </Suspense>
    )}
  </>
}
