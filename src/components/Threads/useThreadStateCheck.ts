import { useEffect, useRef, useState } from 'react'
import type { ThreadProviderObservation, ThreadSnapshot } from '../../../shared/types/thread'

const SILENCE_MS = 60_000
const CHECK_TIMEOUT_MS = 30_000

/** Only observes a visible, silent, acknowledged turn. Never retries its input. */
export function useThreadStateCheck(snapshot: ThreadSnapshot, awaitingInput: boolean) {
  const [check, setCheck] = useState<{ key: string; checking: boolean; observation?: ThreadProviderObservation }>()
  const { thread } = snapshot
  const turn = snapshot.turns?.at(-1)
  const signal = Math.max(thread.connection?.lastNativeSignalAt ?? 0, turn?.startedAt ?? thread.updatedAt)
  const key = JSON.stringify([thread.id, thread.generation, thread.nativeSessionId, thread.rootPath,
    turn?.id, turn?.nativeId, thread.connection?.state, signal])
  const budget = useRef({ key: '', attempts: 0 })
  const eligible = thread.provider === 'codex' && thread.status === 'running' && Boolean(turn?.nativeId)
    && (!turn?.status || turn.status === 'running') && !awaitingInput
  useEffect(() => {
    const observe = window.oxe.thread?.observe
    setCheck(undefined)
    if (!eligible || !observe) return
    if (budget.current.key !== key) budget.current = { key, attempts: 0 }
    let cancelled = false, timer: ReturnType<typeof setTimeout>
    let expiry: ReturnType<typeof setTimeout> | undefined
    const schedule = () => {
      if (cancelled || budget.current.attempts >= 3) return
      const delay = budget.current.attempts === 0 ? Math.max(0, signal + SILENCE_MS - Date.now()) : SILENCE_MS * 2 ** budget.current.attempts
      timer = setTimeout(() => {
        budget.current.attempts++
        setCheck({ key, checking: true })
        let settled = false
        const finish = (value?: ThreadProviderObservation) => {
          if (cancelled || settled) return
          settled = true
          clearTimeout(timer)
          const observation = value?.nativeTurnId && value.nativeTurnId !== turn?.nativeId ? undefined : value
          setCheck({ key, checking: false, observation })
          if (observation && ['completed', 'failed', 'interrupted'].includes(observation.state)) return
          if (observation) expiry = setTimeout(() => setCheck(undefined), SILENCE_MS)
          schedule()
        }
        timer = setTimeout(finish, CHECK_TIMEOUT_MS)
        try { void observe(thread.id).then(finish, () => finish()) } catch { finish() }
      }, delay)
    }
    schedule()
    return () => { cancelled = true; clearTimeout(timer); clearTimeout(expiry) }
  }, [eligible, key, signal, thread.id, turn?.nativeId])
  const current = eligible && check?.key === key ? check : undefined
  return { checking: current?.checking ?? false, observation: current?.observation }
}
