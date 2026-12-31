import type { OxeAgentSkillDetail, OxePersonalAgentView } from '../../store/oxe-agents.store'

export const DEFAULT_STARTER_PROMPTS: readonly string[] = [
  'Planejar a próxima entrega',
  'Resumir prioridades do dia',
  'Escrever um rascunho'
]

export function formatRelativeTimePt(timestampMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000))
  if (diffSec < 60) return 'agora'
  const mins = Math.floor(diffSec / 60)
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  return `${days}d`
}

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
