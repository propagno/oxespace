import { i18n } from '../../i18n'
import type { OxeAgentSkillDetail, OxePersonalAgentView } from '../../store/oxe-agents.store'

export const DEFAULT_STARTER_PROMPTS: readonly string[] = [
  'Planejar a próxima entrega',
  'Resumir prioridades do dia',
  'Escrever um rascunho'
]

export function deriveAgentStarterPrompts(
  agent: Pick<OxePersonalAgentView, 'brief'>,
  skills: readonly OxeAgentSkillDetail[],
  language = i18n.language
): string[] {
  const pt = language?.startsWith('pt')
  const prompts: string[] = []
  const seen = new Set<string>()
  const pushUnique = (value: string): void => {
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed.toLowerCase()) || prompts.length >= 3) return
    seen.add(trimmed.toLowerCase())
    prompts.push(trimmed)
  }

  for (const skill of skills) {
    if (!skill.enabled) continue
    const name = skill.name.trim()
    if (name) pushUnique((pt ? 'Executar ' : 'Run ') + name)
    if (prompts.length >= 3) break
  }

  const brief = agent.brief.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  if (/\b(introductions?|intros?|aberturas?|introducao|introducoes|roteiros?|scripts? de video|gancho|shorts?)\b/.test(brief)) {
    pushUnique(pt ? 'Revisar a abertura do roteiro' : 'Review the opening of the script')
    pushUnique(pt ? 'Sugerir duas primeiras frases' : 'Suggest two opening lines')
  } else if (/\b(pr|pull request|codigo|code|qa|testes?|tests?|diff)\b/.test(brief)) {
    pushUnique(pt ? 'Revisar as alterações' : 'Review the changes')
    pushUnique(pt ? 'Identificar testes que faltam' : 'Identify missing tests')
  } else if (/\b(manha|briefing|resumo|agenda|rotina|priorities|prioridades)\b/.test(brief)) {
    pushUnique(pt ? 'Preparar o briefing de hoje' : 'Prepare today’s briefing')
    pushUnique(pt ? 'Ordenar as prioridades da manhã' : 'Rank this morning’s priorities')
    pushUnique(pt ? 'Listar pendências para amanhã' : 'List items to carry over to tomorrow')
  } else if (/\b(texto|escrever|documento|relatorio|rascunho|email|draft|writing)\b/.test(brief)) {
    pushUnique(pt ? 'Redigir um primeiro rascunho' : 'Write a first draft')
  } else if (/\b(review|revisao|revisar)\b/.test(brief)) {
    pushUnique(pt ? 'Revisar o material' : 'Review the material')
  }
  return prompts
}
