import { Copy, ExternalLink, Globe, PanelsTopLeft } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { openExternalLink } from '../../lib/externalLinks'
import { claudeArtifactLink } from './claudeArtifactLink'
import { useThreadWorkbenchStore } from '../../store/thread-workbench.store'
import { useUIStore } from '../../store/ui.store'
import { Button, copyText } from '../../ui'

export { claudeArtifactUrl } from './claudeArtifactLink'

export function ClaudeArtifactCard({ url, label, threadId, onPreview }: { url: string; label?: string; threadId?: string; onPreview?: () => void }) {
  const { t } = useTranslation('thread')
  const title = t('markdown.claudeArtifact')
  const target = useThreadWorkbenchStore(state => threadId ?? state.focusedId)
  const link = claudeArtifactLink(url)
  if (!link) return null
  const openBrowser = () => {
    if (!target) return
    // WebPreviewPanel checks the conversation's External setting before navigating.
    useUIStore.getState().setPendingWebPreview(`thread:${target}`, url)
    useThreadWorkbenchStore.getState().setView(target, { panel: 'preview' })
    onPreview?.()
  }

  return <span className="thread-artifact-card" role="group" aria-label={title}>
    <span className="thread-artifact-title"><PanelsTopLeft size={15} aria-hidden="true" />{title}</span>
    <span>
      <span>{link.publicLink ? t('gallery.publicLink') : t('gallery.unknown')}</span>
      {link.version && <> · {t('gallery.version', { number: link.version })}</>}
    </span>
    {label && label !== url && <bdi>{label}</bdi>}
    <span className="thread-artifact-url" dir="ltr">{url}</span>
    <span className="thread-artifact-actions">
      <Button size="sm" disabled={!target} icon={<Globe size={14} aria-hidden="true" />} onClick={openBrowser}>
        {t('markdown.openInBrowser')}
      </Button>
      <Button size="sm" variant="ghost" icon={<Copy size={14} aria-hidden="true" />} onClick={() => void copyText(url, 'URL', t('markdown.copied'))}>
        {t('markdown.copyLink')}
      </Button>
      <Button size="sm" variant="ghost" icon={<ExternalLink size={14} aria-hidden="true" />}
        onClick={() => void openExternalLink(url, { source: 'markdown', text: label || url })}>
        {t('preview.openExternal', { ns: 'code' })}
      </Button>
    </span>
  </span>
}
