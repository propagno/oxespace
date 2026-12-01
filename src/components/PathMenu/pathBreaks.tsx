import { Fragment, type ReactNode } from 'react'

/**
 * Inline code with a line break allowed after each `/` and `\` (OXE-528): a long path wraps at its separators instead of
 * jumping whole to the next line and leaving the prose line ragged. The text, its copy and its accessible name are
 * unchanged; words in prose are never broken.
 */
export function withPathBreaks(text: string): ReactNode {
  const parts = text.split(/(?<=[\\/])(?=.)/)
  return parts.length < 2 ? text : parts.map((part, index) => <Fragment key={index}>{index > 0 ? <wbr /> : null}{part}</Fragment>)
}
