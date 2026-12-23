import type { ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '../../ui'
import styles from './DelegationNotice.module.css'

/** The note that a delegated task changed, in the window's corner, until it is viewed or dismissed. */
export function DelegationNotice({ title, branch, onView, onDismiss }: {
  title?: string
  branch?: string
  onView: () => void
  onDismiss: () => void
}): ReactElement {
  const { t } = useTranslation('code')
  return (
    <div role="status" className={styles.notice}>
      <p className={styles.title}>{title || t('delegated.notice')}</p>
      {branch ? <code className={styles.branch}>{branch}</code> : null}
      <div className={styles.actions}>
        <Button size="sm" variant="secondary" onClick={onView}>{t('delegated.view')}</Button>
        <Button size="sm" variant="secondary" onClick={onDismiss}>{t('ui.dismiss', { ns: 'common' })}</Button>
      </div>
    </div>
  )
}
