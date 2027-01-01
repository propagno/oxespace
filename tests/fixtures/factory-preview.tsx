import { createRoot } from 'react-dom/client'
import { initI18n } from '../../src/i18n'
import '../../src/styles/reset.css'
import '../../src/styles/tokens.generated.css'
import '../../src/styles/base.css'
import { FactoryEntry } from '../../src/components/Factory/FactoryEntry'
import { factoryFixtures } from './factory'
import type { FactoryApi, FactoryChanged } from '../../shared/types/factory'

const query = new URLSearchParams(location.search)
const fixture = query.get('case') as keyof typeof factoryFixtures
const snapshot = structuredClone(factoryFixtures[fixture])
snapshot.workspaceId = 'Pedidos'
const en = query.get('lang') === 'en'
snapshot.title = en ? 'Recover offline orders without duplicates' : 'Recuperar pedidos offline sem duplicação'
const names = en ? ['Worktree','Implement','Candidate','Tests','Code','Security','Architecture','Local gate','Push','Pull request','CI','Merge']
  : ['Worktree','Implementar','Candidato','Testes','Código','Segurança','Arquitetura','Gate local','Push','Pull request','CI','Merge']
snapshot.nodes.forEach((n,i) => { n.label = names[i] })
for (const r of snapshot.roles) r.purpose = r.id === 'job' ? (en ? 'Automation' : 'Automação') :
  r.id === 'author' ? 'Codex' : (en ? 'Reviewer' : 'Revisor')
for (const r of snapshot.roles) {
  const author = r.id==='author'
  const job = r.id==='job'
  r.responsibility = en ? author ? 'Recover offline orders' : job ? 'Run the test suite' : 'Review the candidate'
    : author ? 'Recuperar pedidos offline' : job ? 'Executar os testes' : 'Revisar o candidato'
  r.deliverable = en ? author ? 'Idempotent retry' : job ? 'Test report' : 'Independent opinion'
    : author ? 'Reenvio sem duplicação' : job ? 'Relatório de testes' : 'Parecer independente'
  r.rationale = en ? author ? 'Write access limited to the worktree.' : 'Independent verification.'
    : author ? 'Escrita restrita ao worktree.' : 'Verificação independente.'
}
if (fixture === 'failedGate') snapshot.evidence = [{
  id:'proof-architecture', nodeId:'architecture',runId:snapshot.runId,planRevision:1,attempt:1,source:'review',sourceId:'architecture',
  candidateSha:snapshot.candidateSha!,observedAt:snapshot.lastEventAt,result:'failed',
  summary:en ? 'The second submission created a duplicate order.' : 'O segundo envio gravou o pedido duas vezes.'
}]
if (fixture === 'ciPending') snapshot.nodes.find(n=>n.id==='ci')!.state='running'
const listeners = new Set<(change:FactoryChanged) => void>()
const api: FactoryApi = {
  list: async () => ({ items:[snapshot] }),
  get: async () => structuredClone(snapshot),
  events: async () => ({ items:[] }),
  onChanged(listener) { listeners.add(listener); return () => listeners.delete(listener) },
  command: async () => { throw Error('Read only') }
}
Object.assign(window, { oxe: { factory: api, app: { platform:'win32' } }, listeners, snapshot })
Object.assign(document.documentElement.dataset,{ scheme:'mandacaru',mode:query.get('mode'),motion:'reduce' })
void initI18n(query.get('lang') === 'en' ? 'en' : 'pt-BR').then(() =>
  createRoot(document.getElementById('root')!).render(<FactoryEntry workspaceId={snapshot.workspaceId}/>))
