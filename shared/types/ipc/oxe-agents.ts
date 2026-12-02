export const OXE_AGENTS_CHANNELS = {
  list: 'oxe-agents:list',
  get: 'oxe-agents:get',
  create: 'oxe-agents:create',
  update: 'oxe-agents:update',
  delete: 'oxe-agents:delete',
  getMemory: 'oxe-agents:get-memory',
  addMemoryNote: 'oxe-agents:add-memory-note',
  removeMemoryNote: 'oxe-agents:remove-memory-note',
  saveMemory: 'oxe-agents:save-memory',
  listSkills: 'oxe-agents:list-skills',
  saveSkill: 'oxe-agents:save-skill',
  deleteSkill: 'oxe-agents:delete-skill',
  onOpenAgent: 'oxe-agents:open-agent'
} as const

export interface OxeAgentsApi {
  list(): Promise<import('../../../electron/main/services/conversation/oxe-agents.service').OxePersonalAgentRecord[]>
  get(idOrSlug: string): Promise<import('../../../electron/main/services/conversation/oxe-agents.service').OxePersonalAgentRecord | null>
  create(input: import('../../../electron/main/services/conversation/oxe-agents.service').OxeAgentServiceCreateInput): Promise<import('../../../electron/main/services/conversation/oxe-agents.service').OxePersonalAgentRecord>
  update(idOrSlug: string, patch: import('../../../electron/main/services/conversation/oxe-agents.service').OxeAgentServiceUpdateInput): Promise<import('../../../electron/main/services/conversation/oxe-agents.service').OxePersonalAgentRecord>
  delete(idOrSlug: string): Promise<boolean>
  getMemory(idOrSlug: string): Promise<import('../../../electron/main/services/conversation/oxe-agents.service').OxeAgentMemoryDetails>
  addMemoryNote(idOrSlug: string, note: string): Promise<import('../../../electron/main/services/conversation/oxe-agents.service').OxeAgentMemoryDetails>
  removeMemoryNote(idOrSlug: string, index: number): Promise<import('../../../electron/main/services/conversation/oxe-agents.service').OxeAgentMemoryDetails>
  saveMemory(idOrSlug: string, data: import('../../../electron/main/services/conversation/oxe-agents.service').OxeAgentMemorySaveInput): Promise<import('../../../electron/main/services/conversation/oxe-agents.service').OxeAgentMemoryDetails>
  listSkills(idOrSlug: string): Promise<import('../../../electron/main/services/conversation/oxe-agents.service').OxeAgentSkillDetail[]>
  saveSkill(idOrSlug: string, skill: import('../../../electron/main/services/conversation/oxe-agents.service').OxeAgentSkillSaveInput): Promise<import('../../../electron/main/services/conversation/oxe-agents.service').OxeAgentSkillDetail>
  deleteSkill(idOrSlug: string, skillSlug: string): Promise<boolean>
  onOpenAgent?(listener: (request: import('../oxe-agents').OxeAgentOpenRequest) => void): () => void
}
