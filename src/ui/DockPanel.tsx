import type { ReactElement, ReactNode } from 'react'
import styles from './DockPanel.module.css'
import { cx } from './cx'

export function DockPanelHeader({ icon, title, count, actions, close, className }: {
  icon?: ReactNode
  title: ReactNode
  count?: ReactNode
  actions?: ReactNode
  close?: ReactNode
  className?: string
}): ReactElement {
  return <header className={cx(styles.header, className)}>
      {icon ? <span className={styles.icon} aria-hidden="true">{icon}</span> : null}
      <h2 className={styles.title}>{title}</h2>
      {count ? <span className={styles.count}>{count}</span> : null}
      <span className={styles.spacer} />
      {actions ? <span className={styles.actions}>{actions}</span> : null}
      {close}
    </header>
}

/**
 * One anatomy for every docked panel beside the workspace (1.5.2; OxeCode's Changes, Browser, Commit and pull
 * request, Files, Find in files, Worktrees, HTTP calls, Android device, Containers): a header bar (icon, title,
 * count, actions, close, always in that order), an optional toolbar, the body, an optional footer.
 * Not a modal: ToolPanel is the overlay one.
 */
export function DockPanel({ icon, title, count, actions, close, toolbar, footer, label, className, testId, children }: {
  icon?: ReactNode
  title: ReactNode
  /** What the panel holds, said short ("3 files", "12 calls"), or a small status beside the title. */
  count?: ReactNode
  actions?: ReactNode
  /** The close button (an IconButton), always last. */
  close?: ReactNode
  toolbar?: ReactNode
  footer?: ReactNode
  /** Accessible name of the region when the title is not plain text. */
  label?: string
  className?: string
  /** The panel's data-testid, kept by the callers that tests and the app already find by it. */
  testId?: string
  children: ReactNode
}): ReactElement {
  return <section data-ui="dock-panel" data-testid={testId} className={cx(styles.panel, className)} aria-label={label ?? (typeof title === 'string' ? title : undefined)}>
    <DockPanelHeader icon={icon} title={title} count={count} actions={actions} close={close} />
    {toolbar ? <div className={styles.toolbar}>{toolbar}</div> : null}
    <div className={styles.body}>{children}</div>
    {footer ? <footer className={styles.footer}>{footer}</footer> : null}
  </section>
}
