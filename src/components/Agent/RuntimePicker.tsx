import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown } from 'lucide-react'
import type { AgentRuntimeApi, AgentRuntimeChoice, AgentRuntimeOption, AgentRuntimeState, AgentRuntimeTarget, AgentSwitchPreview, AgentSwitchRequest } from '../../../shared/types/agent-runtime'
import type { ThreadModel } from '../../../shared/types/thread'
import { threadProductName } from '../../../shared/threadProviders'
import { AgentProviderIcon } from '../Sidebar/AgentProviderIcon'
import { Button, Dialog, Notice } from '../../ui'

export function runtimeOf(thread: object | undefined) {
  return (thread as { agentRuntime?: AgentRuntimeState } | undefined)?.agentRuntime
}

export function runtimeApi(): AgentRuntimeApi | undefined {
  return (window.oxe as typeof window.oxe & { agentRuntime?: AgentRuntimeApi })?.agentRuntime
}
export function sameTarget(a: AgentRuntimeTarget, b: AgentRuntimeTarget): boolean {
  if (a.kind === 'direct') return b.kind === 'direct' && a.conversationId === b.conversationId
  return b.kind === 'channelMember' && a.channelId === b.channelId && a.agentId === b.agentId
}
export function acceptState(target: AgentRuntimeTarget, current: AgentRuntimeState | undefined, next: AgentRuntimeState | null | undefined) {
  if (!next?.target || !next.active || !sameTarget(target, next.target) || (current && next.revision < current.revision)) return current
  return next
}
export const labelChoice = (choice: AgentRuntimeChoice) =>
  [threadProductName(choice.provider), choice.model, choice.effort].filter(Boolean).join(' · ')

export function RuntimePicker({ target, root, initial, member }: {
  target: AgentRuntimeTarget; root?: string; initial?: AgentRuntimeState; member?: string
}) {
  const { t } = useTranslation('thread')
  const api = runtimeApi()
  const [state, set] = useState(initial)
  const [open, setOpen] = useState(false)
  const [options, setOptions] = useState<AgentRuntimeOption[]>()
  const [option, setOption] = useState<AgentRuntimeOption>()
  const [models, setModels] = useState<ThreadModel[]>([])
  const [choice, setChoice] = useState<AgentRuntimeChoice>()
  const [preview, setPreview] = useState<AgentSwitchPreview>()
  const [error, setError] = useState(false)
  const [failureCode, setFailureCode] = useState('')
  const [busy, setBusy] = useState(false)
  const operation = useRef<AgentSwitchRequest | null>(null)
  const locked = useRef(false)
  const cancellation = useRef<Parameters<AgentRuntimeApi['cancelSwitch']>[0] | null>(null)
  const key = JSON.stringify(target)
  useEffect(() => {
    if (!api) return
    const scope: AgentRuntimeTarget = JSON.parse(key)
    let live = true
    const update = () => {
      void api.getRuntime(scope).then(next => {
        if (!next?.target || !next.active) throw Error()
        if (live) set(previous => acceptState(scope, previous, next))
      }).catch(() => { if (live) setError(true) })
    }
    update()
    let timer: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (timer !== undefined) return
      timer = setTimeout(() => { timer = undefined; update() }, 150)
    }
    const off = scope.kind === 'direct'
      ? window.oxe.thread?.onChanged?.(event => { if (event.threadId === scope.conversationId) schedule() })
      : window.oxe.channel?.onChanged?.(id => { if (scope.channelId === id) schedule() })
    window.addEventListener('focus', update)
    return () => { live = false; clearTimeout(timer); off?.(); window.removeEventListener('focus', update) }
  }, [api, key, open])
  useEffect(() => {
    if (initial) set(previous => acceptState(JSON.parse(key), previous, initial))
  }, [initial, key])
  useEffect(() => {
    if (!open || !api) return
    let live = true
    void api.listChoices(JSON.parse(key)).then(items => { if (live) setOptions(items ?? []) })
      .catch(() => { if (live) setError(true) })
    return () => { live = false }
  }, [key, api, open, state?.revision])
  useEffect(() => {
    if (!option || !open) return
    let live = true
    void window.oxe.thread?.providerModels?.(option.choice.provider, root).then(result => {
      if (live) setModels(result.models)
    }).catch(() => { if (live) setError(true) })
    return () => { live = false }
  }, [option, root, open])
  if (!api) return null
  const reset = () => {
    setOption(undefined); setChoice(undefined); setModels([]); setPreview(undefined); operation.current = null
  }
  const close = () => { if (!locked.current) { reset(); setOpen(false); setError(false) } }
  const run = async (task: () => Promise<void>) => {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError(false)
    setFailureCode('')
    try { await task() } catch (cause) {
      const code = String(cause).match(/agent\.[a-zA-Z]+/)?.[0]
      setFailureCode(code ?? '')
      setError(true)
      try {
        const next = await api.getRuntime(target)
        set(previous => acceptState(target, previous, next))
        if (next?.revision !== state?.revision) reset()
        setOptions(await api.listChoices(target))
      } catch { /* keep the confirmed state, including a pending operation */ }
    } finally { locked.current = false; setBusy(false) }
  }
  const review = () => run(async () => {
    if (!choice) return
    const value = await api.previewSwitch(target, choice)
    if (value.revision !== state?.revision) throw Error('agent.revisionConflict')
    setPreview(value)
    operation.current = { target, expectedRevision: value.revision, operationId: crypto.randomUUID(),
      choice, previewId: value.previewId, consent: value.requiresConsent }
  })
  const confirm = () => run(async () => {
    if (!operation.current || operation.current.expectedRevision !== state?.revision) throw Error()
    const result = await api.requestSwitch(operation.current)
    if (!result?.target || !sameTarget(target, result.target)) throw Error()
    set(previous => acceptState(target, previous, result))
    reset()
    setOpen(false)
  })
  const cancel = () => run(async () => {
    if (!state?.pendingOperationId) return
    if (cancellation.current?.pendingOperationId !== state.pendingOperationId || cancellation.current.expectedRevision !== state.revision) {
      cancellation.current = { target, expectedRevision: state.revision, pendingOperationId: state.pendingOperationId, operationId: crypto.randomUUID() }
    }
    const next = await api.cancelSwitch(cancellation.current)
    if (!next?.target || !sameTarget(target, next.target)) throw Error()
    cancellation.current = null
    set(previous => acceptState(target, previous, next))
    reset()
  })
  const model = models.find(item => item.id === choice?.model)
  const phase = state && state.phase !== 'ready' ? t(`agentMode.${state.phase}`) : ''
  const categories: Record<string, string> = {
    identity: t('agentMode.identity'), conversation: t('agentMode.conversation'),
    approvedMemory: t('agentMode.approvedMemory'), channel: t('agentMode.channel'),
    sharedProfile: t('agentMode.sharedProfile')
  }
  const title = member ? '@' + member : t('agentMode.provider')
  const account = options?.find(item => item.choice.provider === state?.active.provider && item.choice.accountRef === state?.active.accountRef)
  const active = state ? [account?.label || threadProductName(state.active.provider), state.active.model, state.active.effort].filter(Boolean).join(' · ') : title
  const status = [phase, state?.pending && labelChoice(state.pending)].filter(Boolean).join(' · ')
  const frozen = state?.phase === 'applying' || state?.phase === 'outcomeUnknown'
  return <>
    <Button variant="ghost" size="sm" type="button" className="thread-config-trigger thread-chip" onClick={() => setOpen(true)}
      title={[title, active, status].filter(Boolean).join(' · ')} aria-haspopup="dialog">
      {state && <AgentProviderIcon provider={state.active.provider} size={14}/>}
      <span className="thread-chip-text" aria-live="polite">{member && '@' + member + ' · '}{active}{status && ' · ' + status}</span>
      <ChevronDown size={12}/>
    </Button>
    {open && <Dialog size="md" title={title} onClose={close} hideClose={busy}>
      <div className="agent-choices">
        <strong>{active}</strong>
        {status && <Notice intent="warning">{status} {state?.reason === 'agent.authentication' ? t('agentMode.signIn')
          : state?.reason === 'agent.scopeChanged' ? t('agentMode.needsConsent')
          : state?.phase === 'blocked' ? t('agentMode.refresh') : null}</Notice>}
        {error && <Notice intent="danger">{failureCode === 'agent.authentication' ? t('agentMode.signIn') : t('agentMode.refresh')}{failureCode && <small> · {failureCode}</small>}</Notice>}
        {state?.pendingOperationId && state.phase !== 'applying' && <Button size="sm" variant="secondary" disabled={busy} onClick={cancel}>{t(state.phase === 'outcomeUnknown' ? 'agentMode.release' : 'agentMode.cancelSwitch')}</Button>}
        {preview && choice ? <>
          <strong>{active} → {option?.label} · {labelChoice(choice)}</strong>
          <p>{t(member ? 'agentMode.memberScope' : 'agentMode.scope')}</p>
          {preview.context && <p>{t('agentMode.sources', preview.context)} {preview.context.truncated && t('agentMode.partial')}</p>}
          {preview.disclosure.length > 0 && <ul>{preview.disclosure.map((item,i) => <li key={i}>{Object.hasOwn(categories, item) ? categories[item] : item}</li>)}</ul>}
          <div className="agent-action-row">
            <Button size="sm" disabled={busy} variant="ghost" onClick={reset}>{t('common.cancel')}</Button>
            <Button size="sm" disabled={busy || frozen || state?.revision !== preview.revision} onClick={confirm}>
              {t(preview.requiresConsent ? 'agentMode.consent' : 'agentMode.confirm')}
            </Button>
          </div>
          {state?.revision !== preview.revision && <Notice intent="warning">{t('agentMode.refresh')}</Notice>}
        </> : !frozen && <>
          {options?.map((item,i) => <Button variant="ghost" className="agent-row" key={i} type="button" disabled={busy || !item.enabled}
            aria-current={item === option} onClick={() => { setModels([]); setOption(item); setChoice(item.choice) }}>
            <AgentProviderIcon provider={item.choice.provider} size={16}/>
            <span><strong>{item.label}</strong><small>{item.reason || labelChoice(item.choice)}</small></span>
          </Button>)}
          {options?.length === 0 && <p>{t('agentMode.none')}</p>}
          {choice && <>
            {models.length > 0 && <label>{t('config.selectModel')} <select disabled={busy} value={choice.model ?? ''}
              onChange={e => setChoice({ ...choice, model: e.target.value || undefined, effort: undefined })}>
              <option value="">{t('agentMode.default')}</option>
              {models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select></label>}
            {!!model?.efforts.length && <label>{t('config.selectEffort')} <select disabled={busy} value={choice.effort ?? ''}
              onChange={e => setChoice({ ...choice, effort: e.target.value || undefined })}>
              <option value="">{t('agentMode.default')}</option>
              {model.efforts.map(e => <option key={e}>{e}</option>)}
            </select></label>}
            <Button disabled={busy || !state} onClick={review}>{t('agentMode.review')}</Button>
          </>}
        </>}
      </div>
    </Dialog>}
  </>
}
