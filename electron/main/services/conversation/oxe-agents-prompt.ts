import { MAX_CUSTOM_AGENT_INSTRUCTIONS_CHARS } from '../../../../shared/types/custom-agents'
import type { OxePersonalAgentRecord } from './oxe-agents.service'

function clampSection(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  return maxChars <= 3 ? text.slice(0, maxChars) : `${text.slice(0, maxChars - 1).trimEnd()}…`
}

/** Only public profile fields. Briefs have no per-channel approval record. */
export function formatChannelAgentPrompt(agent: Pick<OxePersonalAgentRecord, 'name' | 'role'>): string {
  const clean = (value: string) => value.replace(/[<>\r\n]/g, ' ').trim()
  return [`Channel persona: ${clean(agent.name).slice(0, 80)}`, agent.role && `Role: ${clean(agent.role).slice(0, 160)}`].filter(Boolean).join('\n')
}

export function formatAgentPrompt(agent: OxePersonalAgentRecord): string {
  const brief = agent.brief.trim()
  const aboutYou = agent.memory.aboutYou.trim()
  const notesBlock = agent.memory.notes.map(note => `- ${note}`).join('\n')
  const skillsBlock = agent.skills
    .filter(skill => skill.enabled !== false)
    .map(skill => [`### ${skill.name} (\`${skill.slug}\`)`, skill.description, skill.body].filter(Boolean).join('\n'))
    .join('\n\n')

  const sections = [
    brief,
    aboutYou ? `## About you\n${aboutYou}` : '',
    notesBlock ? `## Remembered notes\n${notesBlock}` : '',
    skillsBlock ? `## Active skills\n${skillsBlock}` : ''
  ].filter(Boolean)

  if (sections.length === 0) return ''
  const full = sections.join('\n\n')
  if (full.length <= MAX_CUSTOM_AGENT_INSTRUCTIONS_CHARS) return full

  const budgeted: string[] = []
  let remaining = MAX_CUSTOM_AGENT_INSTRUCTIONS_CHARS
  const pushBudgeted = (section: string, maxShare: number) => {
    if (!section || remaining <= 0) return
    const sepCost = budgeted.length > 0 ? 2 : 0
    const trimmed = clampSection(section, Math.min(maxShare, remaining - sepCost))
    if (!trimmed) return
    budgeted.push(trimmed)
    remaining -= sepCost + trimmed.length
  }

  if (brief) pushBudgeted(brief, 7_500)
  if (aboutYou) pushBudgeted(`## About you\n${aboutYou}`, 2_500)
  if (notesBlock) pushBudgeted(`## Remembered notes\n${notesBlock}`, 3_000)
  if (skillsBlock) pushBudgeted(`## Active skills\n${skillsBlock}`, remaining)
  return budgeted.join('\n\n').slice(0, MAX_CUSTOM_AGENT_INSTRUCTIONS_CHARS)
}
