import type { AppDatabase } from '../../db'
import type { FactorySnapshot } from '../../../../shared/types/factory'
import type { DelegationInput } from '../../../../shared/types/delegation'
import { digest, ensure } from './policy'

interface Binding { id: string; key: string; baseSha: string; agentProfileId: string }
interface Admission {
  authorized(run: FactorySnapshot, node: string): boolean
  find(key: string): Promise<Binding | undefined>
  create(input: DelegationInput): Promise<Binding>
}
interface Reservation { operation: string; intent: string; task: string | null; state: string }

/** Internal only. Never replay an uncertain spawn on a lookup miss. */
export class FactoryAttempts {
  constructor(private db: AppDatabase, private admission: Admission) {}

  async dispatch(runId: string, nodeId: string, revision: number) {
    const load = () => {
      const row = this.db.prepare('SELECT snapshot FROM factory_runs WHERE id=?').get(runId) as { snapshot: string } | undefined
      ensure(row, 'UNKNOWN_RUN')
      const run = JSON.parse(row.snapshot) as FactorySnapshot
      ensure(run.revision === revision && run.state === 'running' && this.admission.authorized(run, nodeId), 'AUTHORITY_REQUIRED')
      return run
    }
    const run = load()
    const node = run.nodes.find(n => n.id === nodeId)
    ensure(node && node.state === 'ready' && ['implement', 'review'].includes(node.kind), 'NOT_READY')
    const role = run.roles.find(r => r.id === node.roleId)
    ensure(role?.agentProfileId && node.attempt < role.maxAttempts, 'ATTEMPTS_EXHAUSTED')
    const attempt = node.attempt + 1
    const code = node.codeDependencies ?? []
    const baseSha = node.kind === 'implement'
      ? run.correction?.candidateSha ?? (code.length ? run.nodes.find(n => n.id === code[0])?.candidateSha : run.baseSha)
      : run.candidateSha
    ensure(baseSha && node.dependsOn.every(id => run.nodes.some(n => n.id === id && n.state === 'passed' &&
      (!node.codeDependencies?.includes(id) || n.candidateSha === baseSha))), 'PREREQUISITES_REQUIRED')
    const key = 'factory-' + digest([runId, run.planRevision, nodeId, attempt]).slice(0, 40)
    const input: DelegationInput = {
      key, agentProfileId: role.agentProfileId, objective: run.title + ' — ' + node.label, surface: 'thread',
      targetWorkspaceId: run.workspaceId, mode: node.kind === 'implement' ? 'isolated-change' : 'analysis',
      handoff: JSON.stringify({ correction: run.correction, role: role.responsibility, inputs: role.inputs, deliverable: role.deliverable, hash: role.briefingHash, skills: role.skills, review: node.kind === 'review' ? 'Report PASS or FAIL on the first line, then reasons.' : undefined }),
      acceptance: role.acceptance.join('\n'), branchIntent: { strategy: 'generated', baseRef: baseSha }
    }
    const intent = digest(input)
    const args = [runId, nodeId, attempt]
    const read = () => this.db.prepare('SELECT operation,intent,task,state FROM factory_attempts WHERE run=? AND node=? AND attempt=?')
      .get(...args) as Reservation
    const fresh = this.db.transaction(() => {
      load()
      const old = read()
      if (old) {
        ensure(old.operation === key && old.intent === intent, 'ATTEMPT_CONFLICT')
        return false
      }
      this.db.prepare("INSERT INTO factory_attempts(run,node,attempt,version,operation,intent,state) VALUES(?,?,?,?,?,?,'reserved')")
        .run(...args, run.planRevision, key, intent)
      return true
    })()
    const existing = read()
    if (existing.task) return existing
    const binding = fresh ? await this.admission.create(input) : await this.admission.find(key)
    if (!binding) return { ...read(), state: 'unknown' }
    ensure(binding.key === key && binding.baseSha === baseSha && binding.agentProfileId === role.agentProfileId, 'BINDING_MISMATCH')
    return this.db.transaction(() => {
      const current = read()
      ensure(current.operation === key && (!current.task || current.task === binding.id), 'BINDING_CONFLICT')
      this.db.prepare("UPDATE factory_attempts SET task=?,state='bound' WHERE operation=?").run(binding.id, key)
      return read()
    })()
  }
}
