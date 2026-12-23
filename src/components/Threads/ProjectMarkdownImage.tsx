import { observeChatViewport } from './observeChatViewport'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { windowWork } from '../../lib/windowWork'
import { MAX_PROJECT_IMAGE_BYTES } from './markdownImage'

interface Props { workspaceId: string; rootPath: string; file: string; alt?: string }
type Preview = { source: string; local: boolean }

// Only overlap is shared. Each subsequent mount must go through main's root and size checks.
const pending = new Map<string, { controller: AbortController; users: number; task: Promise<Preview | undefined> }>()
function acquire({ workspaceId, rootPath, file }: Props, fallback: boolean) {
  const key = JSON.stringify([workspaceId, rootPath, file, fallback])
  let entry = pending.get(key)
  if (!entry) {
    const controller = new AbortController()
    const task = windowWork.schedule('visible', async () => {
      const result = await window.oxe.fs.readBinary({ workspaceId, rootPath, relativePath: file,
        chatImage: fallback ? 'inline' : 'preview' })
      if (result.size > MAX_PROJECT_IMAGE_BYTES || !/^image\/(png|jpeg|gif|webp)$/.test(result.mimeType)) return
      if (!fallback && result.previewUrl?.startsWith('oxe-media://local/?')) return { source: result.previewUrl, local: true }
      if (result.base64) return { source: 'data:' + result.mimeType + ';base64,' + result.base64, local: false }
    }, controller.signal).catch(() => undefined).finally(() => {
      if (pending.get(key)?.controller === controller) pending.delete(key)
    })
    entry = { controller, users: 0, task }
    pending.set(key, entry)
  }
  const shared = entry
  shared.users++
  return { task: shared.task, release() {
    if (--shared.users === 0 && pending.get(key) === shared) {
      pending.delete(key)
      shared.controller.abort()
    }
  } }
}

export function ProjectMarkdownImage({ workspaceId, rootPath, file, alt }: Props) {
  const { t } = useTranslation('thread')
  const ref = useRef<HTMLSpanElement>(null)
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')
  const [fallback, setFallback] = useState(false)
  const [preview, setPreview] = useState<Preview>()
  useEffect(() => {
    if (near || !ref.current || typeof IntersectionObserver === 'undefined') return
    return observeChatViewport(ref.current, shown => { if (shown) setNear(true) })
  }, [near])
  useEffect(() => {
    if (!near) return
    let live = true
    const request = acquire({ workspaceId, rootPath, file }, fallback)
    void request.task.then(next => { if (live) setPreview(next) })
    return () => { live = false; request.release() }
  }, [workspaceId, rootPath, file, near, fallback])
  if (preview) return <img className="thread-markdown-image" src={preview.source} title={file} alt={alt ?? ''}
    loading="lazy" decoding="async" onError={() => {
      setPreview(undefined)
      if (preview.local) setFallback(true)
    }} />
  return <span ref={ref} className="thread-markdown-reference" title={file}>{alt ? t('markdown.imageAlt', { alt }) : t('markdown.image')}</span>
}
