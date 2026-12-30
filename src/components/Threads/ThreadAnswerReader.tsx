import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ThreadSnapshot } from '../../../shared/types/thread'
import { threadProductName } from '../../../shared/threadProviders'
import { useThreadStore } from '../../store/thread.store'
import { Button, Dialog, IconButton } from '../../ui'
import { ArrowLeftRight, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { ThreadMarkdown } from './ThreadMarkdown'
import { authText } from './ThreadMessageRow'
import { answerCandidate } from './threadTurnPresentation'
import { buildThreadTimeline, turnCompletion } from './threadTimelineModel'
import styles from './ThreadAnswerReader.module.css'

/** Only complete answers in the loaded window. Do not surface private work or a partial response. */
export function completeAnswers(snapshot: Pick<ThreadSnapshot, 'events'> | undefined) {
  if (!snapshot) return []
  const answers = []
  const turns = buildThreadTimeline(snapshot.events)
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index]
    if (turnCompletion(turn.events)?.status !== 'completed') continue
    const answer = answerCandidate(turn.events)
    if (answer?.text.trim() && !answer.textTruncated && !authText(answer.text)) answers.push(answer)
  }
  return answers
}

export function latestAnswer(snapshot: Pick<ThreadSnapshot, 'events'> | undefined) {
  return completeAnswers(snapshot)[0]
}

interface ReaderProps {
  first: string
  second?: string
  onClose: () => void
  returnFocusTo: () => HTMLElement | null
}

export function ThreadAnswerReader({ first, second, onClose, returnFocusTo }: ReaderProps) {
  const { t } = useTranslation('thread')
  const [reversed, setReversed] = useState(false)
  const ids = second ? [first, second] : [first]
  return <Dialog size={second ? 'xl' : 'lg'} expandable title={t(second ? 'header.compareAnswers' : 'header.focusAnswer')}
    description={t('header.answerScope')} onClose={onClose} returnFocusTo={returnFocusTo} testId="thread-answer-reader">
    {second && <div className={styles.tools}>
      <Button size="sm" variant="ghost" icon={<ArrowLeftRight size={14} aria-hidden="true" />} onClick={() => setReversed(value => !value)}>{t('header.swapAnswers')}</Button>
    </div>}
    <div className={styles.grid} data-split={second ? 'true' : undefined}>
      {(reversed ? ids.reverse() : ids).map(id => <ReaderColumn key={id} id={id} reversed={reversed} />)}
    </div>
  </Dialog>
}

type Answer = ReturnType<typeof completeAnswers>[number]
const identity = (answer: Answer) => JSON.stringify([answer.turnId, answer.id])

/** Keep previously read pages even if an incoming snapshot covers a shorter history window. */
export function newerAnswers(saved: Answer[], loaded: Answer[]) {
  const known = new Set(saved.map(identity))
  const additions: Answer[] = []
  for (const answer of loaded) {
    if (known.has(identity(answer))) break
    additions.push(answer)
  }
  return additions
}

function ReaderColumn({ id, reversed }: { id: string; reversed: boolean }) {
  const { t } = useTranslation('thread')
  const snapshot = useThreadStore(state => state.snapshot?.thread.id === id ? state.snapshot : state.snapshotCache[id])
  const events = snapshot?.thread.id === id ? snapshot.events : undefined
  const loaded = useMemo(() => completeAnswers(events && { events }), [events])
  const [answers, setAnswers] = useState(loaded)
  const [position, setPosition] = useState(0)
  const additions = useMemo(() => newerAnswers(answers, loaded), [answers, loaded])
  const answer = answers[position]
  const name = snapshot?.thread.title || t('header.untitledReader')
  const scroll = useRef(new Map<string, number>())
  const prose = useRef<HTMLDivElement>(null)
  const next = useRef<HTMLButtonElement>(null)
  const restored = useRef(false)
  useLayoutEffect(() => {
    const node = prose.current
    if (!node || !answer) return
    const key = identity(answer)
    node.scrollTop = scroll.current.get(key) ?? 0
    if (restored.current) {
      restored.current = false
      ;(next.current ?? node).focus({ preventScroll: true })
    }
  }, [answer, answers, reversed])
  const navigate = (target: number) => {
    if (answer && prose.current) scroll.current.set(identity(answer), prose.current.scrollTop)
    setPosition(target)
  }
  const refresh = () => {
    if (!additions.length) return
    restored.current = true
    setAnswers([...additions, ...answers])
    // The newer arrow, not the notification, changes the answer under the reader.
    if (answer) setPosition(position + additions.length)
  }
  return <section aria-label={name} className={styles.column}>
    <header>
      <div className={styles.identity}>
        {snapshot && <><AgentProviderIcon provider={snapshot.thread.provider} size={16} />
          <span>{threadProductName(snapshot.thread.provider)}</span></>}
        {additions.length > 0 && <Button variant="ghost" size="sm" className={styles.update}
          icon={<RefreshCw size={13} aria-hidden="true" />} onClick={refresh}>{t('header.refreshAnswers')}</Button>}
        {answers.length > 1 && <div className={styles.pager}>
          <IconButton size="sm" label={t('header.olderAnswer')} icon={<ChevronLeft size={14} />} disabled={position >= answers.length - 1} onClick={() => navigate(position + 1)} />
          <span role="status">{answers.length - position} / {answers.length}</span>
          <IconButton ref={next} size="sm" label={t('header.newerAnswer')} icon={<ChevronRight size={14} />} disabled={!position} onClick={() => navigate(position - 1)} />
        </div>}
      </div>
      <h3>{name}</h3>
      <span className="sr-only" role="status">{additions.length ? t('header.newAnswerReady', { name }) : ''}</span>
    </header>
    {answer ? <div key={identity(answer)} ref={prose} onScroll={event => scroll.current.set(identity(answer), event.currentTarget.scrollTop)}
      className={styles.prose} tabIndex={0} role="region" aria-label={t('header.answerOf', { name })}>
      <ThreadMarkdown text={answer.text} threadId={id} turnId={answer.turnId} />
    </div> : <p role="status">{t('header.noAnswer')}</p>}
  </section>
}
