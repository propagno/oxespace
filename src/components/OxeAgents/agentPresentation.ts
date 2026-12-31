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
    if (name) pushUnique(`Executar ${name}`)
    if (prompts.length >= 3) break
  }

  const briefLower = agent.brief.trim().toLowerCase()
  if (prompts.length < 3 && briefLower) {
    if (/\b(pr|pull request|revis[aã]o|c[oó]digo|review|qa|teste)\b/.test(briefLower)) {
      pushUnique('Revisar prioridades técnicas do dia')
    } else if (/\b(manh[aã]|briefing|resumo|agenda|rotina)\b/.test(briefLower)) {
      pushUnique('Preparar o briefing de hoje')
    } else if (/\b(texto|escrever|documento|relat[oó]rio|rascunho|email)\b/.test(briefLower)) {
      pushUnique('Redigir um primeiro rascunho')
    }
  }

  for (const fallback of DEFAULT_STARTER_PROMPTS) {
    pushUnique(fallback)
    if (prompts.length >= 3) break
  }

  return prompts
}
