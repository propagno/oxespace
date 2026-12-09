import { useMemo, useState, type ReactElement } from 'react'
import { Archive, ArchiveRestore, Search, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ConversationThread } from '../../../shared/types/thread'
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, IconButton, InfoHint, Spinner, TextField } from '../../ui'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { displayThreadTitle } from './threadTitle'
import { relativeAge } from './threadAge'
import styles from './ArchivedThreadsDialog.module.css'

export interface ArchivedThreadsDialogProps {
  threads: readonly ConversationThread[]
  restoringId: string | null
  onRestore: (thread: ConversationThread) => Promise<void>
  onDeletePermanent: (thread: ConversationThread) => Promise<void>
  onClearAll: () => Promise<void>
  onClose: () => void
}

export function ArchivedThreadsDialog({
  threads,
  restoringId,
  onRestore,
  onDeletePermanent,
  onClearAll,
  onClose
}: ArchivedThreadsDialogProps): ReactElement {
  const { t, i18n } = useTranslation('thread')
  const isPt = i18n.language === 'pt-BR'
  const [query, setQuery] = useState('')
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [confirmClearAll, setConfirmClearAll] = useState(false)
  const [clearingAll, setClearingAll] = useState(false)

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase()
    if (!term) return threads
    return threads.filter(thread =>
      `${displayThreadTitle(thread.title)} ${thread.provider} ${thread.rootPath}`.toLowerCase().includes(term)
    )
  }, [threads, query])

  const busy = restoringId !== null || deletingId !== null || clearingAll

  const handleDelete = async (thread: ConversationThread): Promise<void> => {
    if (busy) return
    setDeletingId(thread.id)
    try {
      await onDeletePermanent(thread)
    } finally {
      setDeletingId(null)
    }
  }

  const handleClearAllConfirm = async (): Promise<void> => {
    if (clearingAll) return
    setClearingAll(true)
    try {
      await onClearAll()
      setConfirmClearAll(false)
    } finally {
      setClearingAll(false)
    }
  }

  return (
    <>
      <Dialog
        size="lg"
        title={
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <span>{t('sidebar.archived')}</span>
            <Badge intent="neutral">{threads.length}</Badge>
            <InfoHint
              content={
                isPt
                  ? 'Restaure uma conversa arquivada ou exclua permanentemente.'
                  : 'Restore an archived conversation or permanently delete it.'
              }
            />
          </span>
        }
        closeLabel={t('common.close')}
        onClose={onClose}
        testId="archived-threads-dialog"
      >
        <div className={styles.root}>
          <div className={styles.toolbar}>
            <div className={styles.searchWrap}>
              <Search size={14} className={styles.searchIcon} aria-hidden="true" />
              <TextField
                aria-label={t('sidebar.filter')}
                placeholder={isPt ? 'Filtrar arquivadas...' : 'Filter archived...'}
                value={query}
                onChange={event => setQuery(event.currentTarget.value)}
              />
            </div>
            {threads.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className={styles.clearBtn}
                data-testid="clear-archived-btn"
                icon={<Trash2 size={13} aria-hidden="true" />}
                disabled={busy}
                onClick={() => setConfirmClearAll(true)}
              >
                {isPt ? 'Limpar arquivadas' : 'Clear archived'}
              </Button>
            )}
          </div>

          {filtered.length === 0 ? (
            <EmptyState
              compact
              icon={<Archive size={16} />}
              title={
                threads.length === 0
                  ? t('archived.empty')
                  : t('sidebar.noMatches')
              }
            />
          ) : (
            <ul className={styles.list}>
              {filtered.map(thread => {
                const title = displayThreadTitle(thread.title)
                const isRestoring = restoringId === thread.id
                const isDeleting = deletingId === thread.id
                return (
                  <li key={thread.id} className={styles.row} data-testid={`archived-row-${thread.id}`}>
                    <span className={styles.lead} aria-hidden="true">
                      {thread.provider && <AgentProviderIcon provider={thread.provider} size={14} />}
                    </span>
                    <div className={styles.copy}>
                      <span className={styles.title} title={title}>{title}</span>
                      <span className={styles.meta}>
                        <span>{relativeAge(thread.updatedAt)}</span>
                      </span>
                    </div>
                    <div className={styles.actions}>
                      <IconButton
                        size="sm"
                        label={t('sidebar.restoreNamed', { name: title })}
                        title={t('sidebar.restoreConversation')}
                        disabled={busy}
                        icon={isRestoring ? <Spinner size="sm" decorative /> : <ArchiveRestore size={14} aria-hidden="true" />}
                        onClick={() => { void onRestore(thread) }}
                      />
                      <IconButton
                        size="sm"
                        className={styles.dangerIcon}
                        label={t('archived.deleteNamed', { title })}
                        title={t('archived.deletePermanently')}
                        disabled={busy}
                        icon={isDeleting ? <Spinner size="sm" decorative /> : <Trash2 size={14} aria-hidden="true" />}
                        onClick={() => { void handleDelete(thread) }}
                      />
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      </Dialog>

      {confirmClearAll && (
        <ConfirmDialog
          title={isPt ? 'Limpar conversas arquivadas?' : 'Clear archived conversations?'}
          description={t('archived.clearAllDescription', { count: threads.length })}
          confirmLabel={t('archived.deleteAll')}
          cancelLabel={t('common.cancel')}
          danger
          busy={clearingAll}
          onCancel={() => setConfirmClearAll(false)}
          onConfirm={() => { void handleClearAllConfirm() }}
        />
      )}
    </>
  )
}
