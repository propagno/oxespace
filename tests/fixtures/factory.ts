import type { FactorySnapshot, FactoryPlan, FactoryRole, FactoryStep, RunState } from '../../shared/types/factory'

const role = (id: string, agent: boolean): FactoryRole => ({
  id, purpose: id, responsibility: id, inputs: ['offline orders'], deliverable: id,
  acceptance: ['No duplicate order after reconnect'], executor: agent ? 'agent' : 'deterministic',
  ...(agent ? { provider: 'codex', model: 'test-model', agentProfileId: id } : {}),
  mode: id === 'author' ? 'isolated-write' : 'read', skills: [], permissions: [],
  rationale: 'Independent verification', maxAttempts: 2, timeoutSeconds: 600, alternatives: []
})
const checks = ['reconnect', 'code', 'security', 'architecture']
const step = (id: string, kind: FactoryStep['kind'], roleId: string, ...dependsOn: string[]): FactoryStep =>
  ({ id, kind, label: id, dependsOn, roleId, ...(kind === 'check' ? { check: 'npm-test' as const } : {}) })
export const factoryPlan: FactoryPlan = {
  title: 'Offline orders without duplication', baseRef: 'main', baseSha: 'a'.repeat(40), mergePolicy: 'human',
  roles: [role('author', true), role('job', false), ...checks.slice(1).map(id => role(id, true))],
  nodes: [
    step('isolate', 'isolate', 'job'), step('write', 'implement', 'author', 'isolate'),
    { ...step('candidate', 'integrate', 'job', 'write'), codeDependencies: ['write'] },
    ...checks.map((id, i) => ({ ...step(id, i ? 'review' : 'check', i ? id : 'job', 'candidate'), codeDependencies: ['candidate'] })),
    step('local', 'gate', 'job', ...checks), step('push', 'push', 'job', 'local'),
    step('pr', 'pr', 'job', 'push'), step('ci', 'ci', 'job', 'pr'), step('merge', 'merge', 'job', 'ci')
  ]
}
function sample(runId: string, state: RunState, approved = 0, reasonCode?: string): FactorySnapshot {
  const stale = runId === 'changed'
  const candidateSha = approved || stale ? (stale ? 'c' : 'b').repeat(40) : undefined
  const merged = state === 'merged'
  const evidenceIds = checks.slice(0, stale ? 0 : approved === 3 ? 4 : approved).map(id => 'proof-' + id)
  return {
    ...structuredClone(factoryPlan), schemaVersion: 1, workspaceId: 'test', runId, state,
    planRevision: 1, revision: 12, cursor: 'cursor-' + runId, candidateSha,
    nodes: factoryPlan.nodes.map((node, i) => {
      const passed = merged || i < (approved === 4 ? 10 : candidateSha ? 3 + approved : 0)
      const failed = approved === 3 && i === 6
      return { ...node, state: passed ? 'passed' : failed ? 'failed' : stale && checks.includes(node.id) ? 'stale' : 'waiting',
        attempt: passed || failed ? 1 : 0, evidenceIds: evidenceIds.filter(id => id === 'proof-' + node.id) }
    }),
    gates: [{ id: 'local', requirementIds: checks, evidenceIds, approved, required: 4, candidateSha,
      state: stale ? 'stale' : approved === 4 ? 'passed' : approved ? 'failed' : 'pending', reasons: reasonCode ? [reasonCode] : [] }],
    queue: { active: 0, waiting: state === 'queued' ? 1 : 0, projectLimit: 4, globalLimit: 12, reasonCode },
    delivery: approved === 4 ? {
      push: 'pushed', pr: { id: 'pr1', number: 1, url: 'https://example.invalid/pull/1', state: merged ? 'merged' : 'open' },
      checks: merged ? 'passed' : 'pending', review: merged ? 'approved' : 'pending', queued: false,
      merge: merged ? 'merged' : runId === 'unknown' ? 'unknown' : 'pending', mergeSha: merged ? 'd'.repeat(40) : undefined, reasonCode
    } : undefined,
    allowedActions: merged ? [] : [{ action: state === 'proposed' ? 'request_approval' : state === 'awaiting_approval' ? 'approve' : approved === 3 ? 'request_correction' : 'reconcile',
      targetId: approved === 3 ? 'architecture' : runId, available: true, confirmationRequired: state === 'awaiting_approval' }],
    lastEventAt: '2026-01-01T00:00:00.000Z'
  }
}
export const factoryFixtures = {
  proposed: sample('proposal', 'proposed'), capacity: sample('capacity', 'queued', 0, 'CONCURRENCY_LIMIT'),
  failedGate: sample('failed', 'blocked', 3, 'REVIEW_FAILED'), ciPending: sample('ci', 'awaiting_merge', 4, 'CI_PENDING'),
  shaChanged: sample('changed', 'blocked', 0, 'CANDIDATE_CHANGED'), approvalPending: sample('approval', 'awaiting_approval'),
  interrupted: sample('restart', 'interrupted', 0, 'AUTHORITY_REQUIRED'),
  unknown: sample('unknown', 'awaiting_merge', 4, 'REMOTE_UNKNOWN'), merged: sample('merged', 'merged', 4)
}
