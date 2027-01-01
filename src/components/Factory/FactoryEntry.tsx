import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Workflow } from 'lucide-react'
import type { FactorySnapshot } from '../../../shared/types/factory'
import { isSameRootPath } from '../../../shared/utils/path'
import { useWorkspaceStore } from '../../store/workspace.store'
import { Button, Popover } from '../../ui'
import s from './FactoryEntry.module.css'
import { bridge } from './client'
import { useCopy } from './labels'

const Surface = lazy(() => import('./FactorySurface'))

export function FactoryEntry({ workspaceId, rootPath, contextual = false, sidebar = false }: {
  workspaceId?: string; rootPath?: string; contextual?: boolean; sidebar?: boolean
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const [target, open] = useState<{ workspace: string; run?: string }>()
  const [notice, set] = useState<{ run: FactorySnapshot; workspace: string; rootPath?: string; codeId?: string }>()
  const returning = useRef(false)
  // Restore on the close commit, before a deferred Radix cleanup can race the
  // underlying composer. Keep any explicit focus transfer to another control.
  useLayoutEffect(() => {
    if (target || !returning.current) return
    returning.current = false
    if (document.activeElement === document.body) trigger.current?.focus({ preventScroll: true })
  }, [target])
  const api = bridge()
  const { t } = useCopy()
  const codeId = useWorkspaceStore(state => {
    if (!workspaceId?.startsWith('thread:')) return workspaceId
    const platform = window.oxe?.app?.platform
    if (!api || !rootPath || !platform) return
    const matches = state.workspaces.filter(w => isSameRootPath(w.rootPath, rootPath, platform))
    return matches.length === 1 ? matches[0].id : undefined
  })
  const hasShortRoot = useWorkspaceStore(state => window.oxe?.app?.platform === 'win32' &&
    state.workspaces.some(w => /~\d/.test(w.rootPath)))
  const workspace = workspaceId
  const proposal = notice && notice.workspace === workspace && notice.rootPath === rootPath &&
    notice.codeId === codeId ? notice.run : undefined
  const codeName = useWorkspaceStore(state => state.workspaces.find(w => w.id === codeId)?.name)
  const project = workspaceId?.startsWith('thread:') ? rootPath?.split(/[\\/]/).filter(Boolean).at(-1) : codeName
  // Changes are workspace-scoped. Never attribute a plan to a specific author or parse Markdown.
  useEffect(() => {
    if (!api || !contextual || !workspace) return
    let closed = false
    let scheduled = false
    let pending: { workspaceId: string; runId: string; revision: number } | undefined
    const drain = async () => {
      while (pending && !closed) {
        const change = pending
        pending = undefined
        try {
          const run = await api.get({ workspaceId:change.workspaceId, runId:change.runId })
          if (closed || pending || run.schemaVersion !== 1 || run.workspaceId !== change.workspaceId ||
            run.runId !== change.runId || run.revision < change.revision) continue
          set(['proposed','awaiting_approval'].includes(run.state) ? { run, workspace, rootPath, codeId } : undefined)
        } catch { if (!closed && !pending) set(undefined) }
      }
      scheduled = false
    }
    let resolving: Promise<string | undefined> | undefined
    const stop = api.onChanged(async change => {
      if (closed) return
      if (change.workspaceId !== workspace && change.workspaceId !== codeId) {
        // Only Main can bind a Windows short path to this Chat's registered checkout.
        if (codeId || !hasShortRoot || !rootPath || !api.projects) return
        resolving ??= api.projects().then(items => items.find(p =>
          p.chatWorkspaceId === workspace && p.rootPath === rootPath)?.workspaceId
        ).catch(() => undefined).finally(() => { resolving = undefined })
        const resolved = await resolving
        if (closed || resolved !== change.workspaceId) return
      }
      if (pending?.runId === change.runId && pending.revision >= change.revision) return
      pending = change
      if (!scheduled) {
        scheduled = true
        queueMicrotask(() => void drain())
      }
    })
    return () => { closed = true; stop() }
  }, [api,contextual,workspace,codeId,hasShortRoot,rootPath])
  if (contextual && !api) return null
  return <>
    {proposal ? <div className={s.proposal}>
      <Popover side="top" label={t('factory.planSummary')} trigger={<Button size="sm" variant="ghost">{t('factory.name')} · v{proposal.planRevision}</Button>}>
      <div className={s.summary}>
      <small>{t('factory.name')} · {project ?? proposal.workspaceId} → {proposal.baseRef} · v{proposal.planRevision}</small>
      <p><b>{proposal.title}</b></p>
      <p>{proposal.roles.map(r => r.purpose).join(', ')}
      {' · '}{proposal.nodes.filter(n => n.kind === 'check' || n.kind === 'review').length} {t('factory.checks')}</p>
      <p>{t('factory.isolatedWrite')} · {proposal.roles.filter(r => r.mode === 'isolated-write').map(r => r.purpose).join(', ') || '—'}</p>
      </div>
      </Popover>
      <strong title={proposal.title}>{proposal.title}</strong>
      <Button ref={trigger} aria-haspopup="dialog" size="sm" onClick={() => open({ workspace:proposal.workspaceId,run:proposal.runId })}>{t('factory.reviewPlan')}</Button>
    </div> : <Button ref={trigger} aria-haspopup="dialog" size="sm" variant="ghost"
      className={sidebar ? s.trigger : undefined} icon={<Workflow size={15} aria-hidden="true" />}
      onClick={() => open({ workspace:workspace ?? '' })}>{t('factory.name')}</Button>}
    {target && <Suspense fallback="…"><Surface api={api} initial={target.workspace} initialRoot={rootPath} initialRun={target.run}
      returnFocusTo={() => trigger.current} close={() => { returning.current = true; open(undefined) }} /></Suspense>}
  </>
}
