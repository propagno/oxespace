import { i18n } from '../../i18n'
import type { OxeAgentSkillDetail, OxePersonalAgentView } from '../../store/oxe-agents.store'

export const DEFAULT_STARTER_PROMPTS: readonly string[] = [
  'Planejar a próxima entrega',
  'Resumir prioridades do dia',
  'Escrever um rascunho'
]

export function deriveAgentStarterPrompts(
  agent: Pick<OxePersonalAgentView, 'brief'>,
  skills: readonly OxeAgentSkillDetail[]
): string[] {
  const pt = i18n.language?.startsWith('pt')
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

  const briefLower = agent.brief.trim().toLowerCase()
  if (prompts.length < 3 && briefLower) {
    if (/\b(pr|pull request|revis[aã]o|c[oó]digo|review|qa|teste)\b/.test(briefLower)) {
      pushUnique(pt ? 'Revisar prioridades técnicas do dia' : 'Review today’s technical priorities')
    } else if (/\b(manh[aã]|briefing|resumo|agenda|rotina)\b/.test(briefLower)) {
      pushUnique(pt ? 'Preparar o briefing de hoje' : 'Prepare today’s briefing')
    } else if (/\b(texto|escrever|documento|relat[oó]rio|rascunho|email)\b/.test(briefLower)) {
      pushUnique(pt ? 'Redigir um primeiro rascunho' : 'Write a first draft')
    }
  }

  for (const fallback of pt ? DEFAULT_STARTER_PROMPTS : ['Plan the next delivery', 'Summarize today’s priorities', 'Write a draft']) {
    pushUnique(fallback)
    if (prompts.length >= 3) break
  }

  return prompts
}
