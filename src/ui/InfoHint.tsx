import { useId, type CSSProperties, type ReactElement, type ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'
import { FloatingHoverCard } from '../components/Media/FloatingHoverCard'
import { cx } from './cx'
import styles from './InfoHint.module.css'

const SR_ONLY_STYLE: CSSProperties = {
  position: 'absolute',
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: 'hidden',
  clip: 'rect(0, 0, 0, 0)',
  whiteSpace: 'nowrap',
  border: 0
}

export interface InfoHintProps {
  /** Explanation shown on hover/focus inside a portaled floating card. */
  content: ReactNode
  /** Accessible label for the trigger button. */
  label?: string
  /** Optional max width of the floating card (default 290px). */
  maxWidth?: number
  /** Preferred placement side. */
  side?: 'top' | 'bottom' | 'left' | 'right'
  className?: string
  testId?: string
}

/**
 * Quiet inline exclamation mark (`!`) trigger that keeps interfaces calm and
 * free of explanatory walls of text while keeping full guidance one hover away.
 */
export function InfoHint({
  content,
  label = 'Details',
  maxWidth = 290,
  side = 'top',
  className,
  testId
}: InfoHintProps): ReactElement | null {
  const hintId = useId()
  if (content === null || content === undefined || content === false || content === '') return null

  return (
    <>
      <FloatingHoverCard
        preferredSide={side}
        maxWidth={maxWidth}
        openDelay={110}
        closeDelay={80}
        className={cx(styles.wrap, className)}
        testId={testId ? `${testId}-card` : 'info-hint-card'}
        content={() => <div className={styles.body}>{content}</div>}
      >
        <button
          type="button"
          className={styles.trigger}
          aria-label={label}
          aria-describedby={hintId}
          data-ui="info-hint"
          data-testid={testId ?? 'info-hint'}
          onClick={event => event.stopPropagation()}
        >
          <CircleAlert size={13} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </FloatingHoverCard>
      <span id={hintId} style={SR_ONLY_STYLE}>{content}</span>
    </>
  )
}
