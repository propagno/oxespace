import { useEffect, useRef, useState, type ReactElement } from 'react'
import { cx } from './cx'
import styles from './SwapLabel.module.css'

export interface SwapLabelProps {
  /** Text rendered inside the label. Changing it plays a crisp slide + blur swap transition. */
  text: string
  className?: string
}

/**
 * Animated inline text label (Emil Kowalski / OpenBot SwapLabel craft):
 * slides in with a subtle 2px blur on text change while keeping zero layout jump
 * and honoring `[data-motion='reduce']`.
 */
export function SwapLabel({ text, className }: SwapLabelProps): ReactElement {
  const prevRef = useRef(text)
  const [swapKey, setSwapKey] = useState(0)

  useEffect(() => {
    if (prevRef.current !== text) {
      prevRef.current = text
      setSwapKey(k => k + 1)
    }
  }, [text])

  return (
    <span className={cx(styles.root, className)} data-ui="swap-label">
      <span key={swapKey} className={swapKey > 0 ? styles.entering : styles.steady}>
        {text}
      </span>
    </span>
  )
}
