import type { KeyboardEvent, ReactElement, Ref } from 'react'
import { useTranslation } from 'react-i18next'
import type { ThreadRequest, ThreadRequestResponse } from '../../../shared/types/thread'
import { Button, cx } from '../../ui'

/** What the agent hears when the plan is sent back without a comment: it keeps planning, as Claude Code's "No, keep planning". */
export const KEEP_PLANNING_REASON = 'Keep planning: the plan is not approved yet. Revise it before changing anything.'

export type PlanImplementMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plain'

/**
 * OXE-530: the ways to implement an approved plan, from the modes main says this conversation can run it in
 * (claude-conversation.ts planModesFor). Only what the provider can do is listed; a request with none (another
 * provider, an older request, read-only access) offers one plain Implement.
 */
export function planImplementModes(request: Pick<ThreadRequest, 'planModes'>): PlanImplementMode[] {
  const modes = request.planModes?.filter(mode => mode === 'default' || mode === 'acceptEdits' || mode === 'bypassPermissions') ?? []
  return modes.length ? modes : ['plain']
}

/**
 * The answer for one choice. Comments ride along with every choice: sent back with Keep planning, and with Implement
 * handed to the CLI as the plan it approves (its edited-plan path), so the agent reads them before it starts.
 */
export function planResponse(choice: PlanImplementMode | 'keep', plan: string | undefined, feedback: string): ThreadRequestResponse {
  if (choice === 'keep') return { decision: 'decline', reason: feedback || KEEP_PLANNING_REASON }
  return {
    decision: 'accept',
    ...(choice === 'default' || choice === 'acceptEdits' ? { planMode: choice } : {}),
    ...(feedback && plan ? { updatedInput: { plan: `${plan}\n\n${feedback}` } } : {})
  }
}

/** Keys 1 (keep planning) and 2… (each way to implement) on the plan card, never while typing. */
export function planKey(event: KeyboardEvent<HTMLElement>, modes: PlanImplementMode[], choose: (choice: PlanImplementMode | 'keep') => void): boolean {
  if (!/^[1-9]$/.test(event.key)) return false
  const index = Number(event.key) - 1
  const choice = index === 0 ? 'keep' : modes[index - 1]
  if (!choice) return false
  event.preventDefault()
  choose(choice)
  return true
}

const LABELS: Record<PlanImplementMode, string> = {
  default: 'planReview.implementManual',
  acceptEdits: 'planReview.implementAcceptEdits',
  bypassPermissions: 'planReview.implementFullAccess',
  plain: 'planReview.implement'
}

/**
 * The plan card's footer (OXE-530), as in Claude Code and VS Code: Keep planning (1, secondary; sends the comments and
 * stays in Plan mode), then each way to implement (2, 3). The first way is the primary action; accepting edits, when
 * offered, is never the primary one.
 */
export function PlanDecisionButtons({ modes, comments, disabled, keycap, keycapOnAccent, decline, quiet, keepRef, onChoose }: {
  modes: PlanImplementMode[]
  comments: number
  disabled: boolean
  keycap: string
  keycapOnAccent: string
  decline: string
  quiet: string
  /** Keep planning takes the first focus, as Deny does on a command: Enter there never runs anything. */
  keepRef?: Ref<HTMLButtonElement>
  onChoose: (choice: PlanImplementMode | 'keep') => void
}): ReactElement {
  const { t } = useTranslation('thread')
  return <>
    <Button ref={keepRef} variant="secondary" aria-keyshortcuts="1" data-ui="plan-keep-planning" className={cx('thread-request-decline', decline)} title={t('planReview.keepPlanningHint')} disabled={disabled} onClick={() => onChoose('keep')}>
      <kbd className={keycap} data-ui="option-key" data-option-key="1" aria-hidden="true" />{comments ? t('planReview.keepPlanningCount', { count: comments }) : t('planReview.keepPlanning')}
    </Button>
    {modes.map((mode, index) => {
      const primary = index === 0
      const key = String(index + 2)
      return <span key={mode} className={quiet}>
        <Button variant={primary ? 'primary' : 'secondary'} aria-keyshortcuts={key} data-ui="plan-implement" data-plan-mode={mode} className={primary ? undefined : quiet} title={t(`${LABELS[mode]}Hint` as 'planReview.implementHint')} disabled={disabled} onClick={() => onChoose(mode)}>
          <kbd className={cx(keycap, primary && keycapOnAccent)} data-ui="option-key" data-option-key={key} aria-hidden="true" />{t(LABELS[mode] as 'planReview.implement')}
        </Button>
      </span>
    })}
  </>
}
