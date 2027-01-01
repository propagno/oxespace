import type { FactoryPlan, FactoryRole, FactorySnapshot } from '../../../shared/types/factory'

export type EditableField = 'responsibility' | 'deliverable' | 'agentProfileId'
export type Edit = { id: string; field: EditableField; before: string; value: string }
export type Draft = { revision: number; edits: Edit[] }

export function updateDraft(run: FactorySnapshot, draft: Draft | undefined, id: string, field: EditableField, value: string) {
  const edits = (draft?.edits ?? []).filter(e => e.id !== id || e.field !== field)
  const before = run.roles.find(r => r.id === id)?.[field] ?? ''
  if (before !== value) edits.push({ id, field, before, value })
  return edits.length ? { revision: draft?.revision ?? run.revision, edits } : undefined
}

// Only writable plan fields cross the bridge. The Main recalculates briefingHash.
export function revisionPlan(run: FactorySnapshot, draft?: Draft): FactoryPlan | undefined {
  if (!draft || draft.revision !== run.revision) return
  const { title, baseRef, baseSha, mergePolicy } = run
  const roles: FactoryRole[] = run.roles.map(role => {
    const copy = { ...role }
    delete copy.briefingHash
    return copy
  })
  for (const { id, field, value } of draft.edits) {
    const role = roles.find(r => r.id === id)
    if (!role || !value.trim() || value.length > 320) return
    if (field === 'agentProfileId' && (role.executor !== 'agent' || !role.alternatives.includes(value))) return
    role[field] = value
  }
  const nodes = run.nodes.map(({ id, kind, check, label, dependsOn, codeDependencies, roleId }) =>
    ({ id, kind, ...(check && { check }), label, dependsOn, ...(codeDependencies && { codeDependencies }), roleId }))
  return { title, baseRef, baseSha, mergePolicy, roles, nodes }
}
