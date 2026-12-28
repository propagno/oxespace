import { observeChatViewport } from './observeChatViewport'
import { Fragment, memo, useEffect, useRef, useState } from 'react'
import type { CodeToken } from './codeHighlight'
import { classifyDiffLine } from './threadCodeBlockActions'

const LINES = 96
const TOKENS = 256

// Virtualize decoration nodes, keeping all text available for selection, search and assistive technology.
function decorateDiff(text: string) {
  const trailingNewline = text.endsWith('\n')
  const lines = (trailingNewline ? text.slice(0, -1) : text).split('\n')
  return lines.map((line, index) => {
    const kind = classifyDiffLine(line)
    const needsNewline = index < lines.length - 1 || trailingNewline
    const tokenClass = kind === 'added' || kind === 'removed' ? ' tk-' + kind : ''
    return <Fragment key={index}><span className={'thread-diff-code-line is-' + kind + tokenClass} data-diff-line={kind}>{line}</span>{needsNewline ? '\n' : null}</Fragment>
  })
}

function decorateTokens(tokens: CodeToken[]) {
  return tokens.map((token, index) => token.kind ? <span key={index} className={'tk-' + token.kind}>{token.text}</span> : token.text)
}

const CodePage = memo(function CodePage({ text, tokens }: { text: string; tokens?: CodeToken[] }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    const node = ref.current
    if (!node) return
    return observeChatViewport(node, setShown)
  }, [])
  return <span ref={ref} data-code-page="">{shown ? (tokens ? decorateTokens(tokens) : decorateDiff(text)) : text}</span>
}, (previous, next) => {
  // The parser emits new arrays for an append. Reconcile only changed
  // pages, including a retokenized prefix of a multiline string or comment.
  if (previous.text !== next.text) return false
  const before = previous.tokens, after = next.tokens
  if (before === after) return true
  if (!before || !after || before.length !== after.length) return false
  return before.every((token, i) => token.kind === after[i].kind && token.text === after[i].text)
})

export const ThreadCodePages = memo(function ThreadCodePages({ text, tokens, diff }: { text: string; tokens: CodeToken[] | null; diff: boolean }) {
  const canObserve = typeof IntersectionObserver !== 'undefined'
  if (!diff) {
    if (!tokens) return text
    if (!canObserve || tokens.length <= TOKENS * 2) return decorateTokens(tokens)
    const pages = []
    for (let i = 0; i < tokens.length; i += TOKENS) {
      const part = tokens.slice(i, i + TOKENS)
      pages.push(<CodePage key={i} tokens={part} text={part.map(token => token.text).join('')} />)
    }
    return pages
  }
  if (!canObserve) return decorateDiff(text)
  const pages = []
  for (let start = 0; start < text.length;) {
    let end = start
    for (let n = 0; n < LINES && end < text.length; n++) {
      const next = text.indexOf('\n', end)
      end = next < 0 ? text.length : next + 1
    }
    if (!start && end === text.length) return decorateDiff(text)
    pages.push(<CodePage key={start} text={text.slice(start, end)} />)
    start = end
  }
  return pages
})
