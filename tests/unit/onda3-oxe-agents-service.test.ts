import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildModeAndAgentPromptBlock,
  discoverCustomAgents,
  effectiveAdapterConfiguration,
  findCustomAgent
} from '../../electron/main/services/conversation/custom-agents.service'
import {
  MAX_OXE_AGENT_FILE_BYTES,
  MAX_OXE_AGENT_MEMORY_TOKENS,
  OxeAgentsService,
  isValidOxeAgentSlug,
  slugifyOxeAgentName
} from '../../electron/main/services/conversation/oxe-agents.service'
import {
  MAX_CUSTOM_AGENT_INSTRUCTIONS_CHARS,
  MAX_CUSTOM_AGENTS
} from '../../shared/types/custom-agents'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
})

describe('Onda 3 · OxeAgentsService personal agent home', () => {
  it('starts completely empty without pre-baked bots and stays read-only on list/get', () => {
    const base = makeTempDir('onda3-empty-')
    const missingRoot = join(base, 'does-not-exist-yet')
    const service = new OxeAgentsService({ rootDir: missingRoot })

    expect(service.list()).toEqual([])
    expect(service.get('anything')).toBeNull()
    expect(existsSync(missingRoot)).toBe(false)
  })

  it('supports full CRUD with disk layout, unique slugs, updatedAt sorting, and safe deletion', () => {
    const rootDir = makeTempDir('onda3-crud-')
    const service = new OxeAgentsService({ rootDir })

    const first = service.create({
      name: 'Café & Cajú',
      role: 'Daily triage & review partner',
      brief: 'Start every morning by summarizing open threads.',
      face: { shape: 'caju', color: '#FF6B4A', eyeStyle: 'cheerful' },
      provider: 'claude',
      accountId: 'acc-work',
      model: 'claude-sonnet-4-5',
      mode: 'plan',
      defaultWorkspaceId: 'ws-main'
    })

    expect(first.slug).toBe('cafe-caju')
    expect(first.name).toBe('Café & Cajú')
    expect(first.brief).toBe('Start every morning by summarizing open threads.')
    expect(first.instructions).toBe(first.brief)
    expect(first.face).toEqual({ shape: 'caju', color: '#FF6B4A', eyeStyle: 'cheerful' })
    expect(first.provider).toBe('claude')
    expect(first.accountId).toBe('acc-work')
    expect(first.model).toBe('claude-sonnet-4-5')
    expect(first.mode).toBe('plan')
    expect(first.defaultWorkspaceId).toBe('ws-main')
    expect(first.memoryCount).toBe(0)
    expect(first.skillsCount).toBe(0)

    // Verify exact disk home structure
    const agentDir = join(rootDir, 'cafe-caju')
    expect(existsSync(join(agentDir, 'agent.json'))).toBe(true)
    expect(existsSync(join(agentDir, 'BRIEF.md'))).toBe(true)
    expect(existsSync(join(agentDir, 'memory', 'notes.md'))).toBe(true)
    expect(existsSync(join(agentDir, 'memory', 'about-you.md'))).toBe(true)
    expect(existsSync(join(agentDir, 'skills'))).toBe(true)

    const diskJson = JSON.parse(readFileSync(join(agentDir, 'agent.json'), 'utf8'))
    expect(diskJson).toMatchObject({
      id: first.id,
      slug: 'cafe-caju',
      name: 'Café & Cajú',
      face: { shape: 'caju', color: '#FF6B4A', eyeStyle: 'cheerful' },
      provider: 'claude',
      accountId: 'acc-work',
      model: 'claude-sonnet-4-5',
      mode: 'plan',
      defaultWorkspaceId: 'ws-main'
    })

    // Duplicate display name allocates unique sequential slug
    const second = service.create({ name: 'Café & Cajú', brief: 'Second persona' })
    expect(second.slug).toBe('cafe-caju-2')

    // Lookup by id and by slug
    expect(service.get(first.id)?.slug).toBe('cafe-caju')
    expect(service.get('cafe-caju-2')?.id).toBe(second.id)

    // Update metadata, face, and brief
    const updated = service.update(first.id, {
      name: 'Cajú Matinal',
      brief: 'Keep summaries under 5 crisp bullets.',
      face: { shape: 'mangaba', eyeStyle: 'focused' },
      provider: null,
      model: 'gpt-5',
      mode: 'ask'
    })
    expect(updated.name).toBe('Cajú Matinal')
    expect(updated.brief).toBe('Keep summaries under 5 crisp bullets.')
    expect(updated.face).toEqual({ shape: 'mangaba', color: '#FF6B4A', eyeStyle: 'focused' })
    expect(updated.provider).toBeUndefined()
    expect(updated.model).toBe('gpt-5')
    expect(updated.mode).toBe('ask')

    // Force distinct timestamps to verify updatedAt desc sorting
    const secondJsonPath = join(rootDir, second.slug, 'agent.json')
    const secondJson = JSON.parse(readFileSync(secondJsonPath, 'utf8'))
    secondJson.updatedAt = '2025-01-01T00:00:00.000Z'
    writeFileSync(secondJsonPath, JSON.stringify(secondJson, null, 2))

    const listed = service.list()
    expect(listed.map(a => a.slug)).toEqual(['cafe-caju', 'cafe-caju-2'])

    // Delete removes only the validated child folder
    expect(service.delete(second.id)).toBe(true)
    expect(existsSync(join(rootDir, 'cafe-caju-2'))).toBe(false)
    expect(existsSync(join(rootDir, 'cafe-caju'))).toBe(true)
    expect(service.delete('missing-id')).toBe(false)
  })

  it('manages memory notes, about-you preferences, and exact token budget calculation', () => {
    const rootDir = makeTempDir('onda3-memory-')
    const service = new OxeAgentsService({ rootDir })
    const agent = service.create({ name: 'Memory Helper' })

    const m1 = service.addMemoryNote(agent.id, 'Prefers pt-BR replies for morning briefings')
    expect(m1.notes).toEqual(['Prefers pt-BR replies for morning briefings'])
    expect(m1.facts).toEqual(m1.notes)
    expect(m1.entryCount).toBe(1)
    expect(m1.maxTokens).toBe(MAX_OXE_AGENT_MEMORY_TOKENS)

    const m2 = service.addMemoryNote(agent.id, 'Keep PR checklists short\nwith concrete file links')
    expect(m2.notes).toEqual([
      'Prefers pt-BR replies for morning briefings',
      'Keep PR checklists short with concrete file links'
    ])

    const saved = service.saveMemory(agent.id, {
      aboutYou: 'Senior engineer based in Aracaju, Sergipe.',
      rawNotes: '# Personal Notes\n- First note\n- Second note\n- Third note\n'
    })
    expect(saved.notes).toEqual(['First note', 'Second note', 'Third note'])
    expect(saved.aboutYou).toBe('Senior engineer based in Aracaju, Sergipe.')
    expect(saved.summary).toBe('Senior engineer based in Aracaju, Sergipe.')
    expect(saved.estimatedTokens).toBe(Math.ceil((saved.rawNotes.length + saved.aboutYou.length) / 4))
    expect(saved.maxTokens).toBe(4000)

    // Removing index 1 preserves the heading and remaining bullets
    const afterRemove = service.removeMemoryNote(agent.id, 1)
    expect(afterRemove.notes).toEqual(['First note', 'Third note'])
    expect(afterRemove.rawNotes).toContain('# Personal Notes')

    // List reflects computed memoryCount
    expect(service.get(agent.id)?.memoryCount).toBe(2)

    // Rejects empty notes and oversized memory writes (> 64 KiB)
    expect(() => service.addMemoryNote(agent.id, '   ')).toThrow()
    expect(() => service.saveMemory(agent.id, { rawNotes: 'x'.repeat(MAX_OXE_AGENT_FILE_BYTES + 10) })).toThrow()
  })

  it('supports skills CRUD under skills/<slug>/SKILL.md and updates skillsCount', () => {
    const rootDir = makeTempDir('onda3-skills-')
    const service = new OxeAgentsService({ rootDir })
    const agent = service.create({ name: 'Skillful Helper' })

    const created = service.saveSkill(agent.id, {
      name: 'Morning Triage',
      description: 'Groups inbox items into urgent, today, and later',
      body: '1. Read open PRs\n2. Flag blockers first'
    })
    expect(created.slug).toBe('morning-triage')
    expect(created.enabled).toBe(true)
    expect(existsSync(join(rootDir, agent.slug, 'skills', 'morning-triage', 'SKILL.md'))).toBe(true)

    const disabled = service.saveSkill(agent.id, {
      slug: 'archive-cleanup',
      name: 'Archive Cleanup',
      description: 'Disabled experimental routine',
      body: 'Do not include when disabled.',
      enabled: false
    })
    expect(disabled.enabled).toBe(false)

    const skills = service.listSkills(agent.id)
    expect(skills.map(s => s.slug)).toEqual(['archive-cleanup', 'morning-triage'])
    expect(service.get(agent.id)?.skillsCount).toBe(2)

    // Update existing skill in-place
    const updated = service.saveSkill(agent.id, {
      slug: 'morning-triage',
      name: 'Morning Triage v2',
      description: 'Updated triage workflow',
      body: '1. Prioritize production alerts'
    })
    expect(updated.name).toBe('Morning Triage v2')
    expect(service.listSkills(agent.id)).toHaveLength(2)

    // Delete skill
    expect(service.deleteSkill(agent.id, 'archive-cleanup')).toBe(true)
    expect(service.listSkills(agent.id).map(s => s.slug)).toEqual(['morning-triage'])
    expect(service.deleteSkill(agent.id, 'non-existent')).toBe(false)
  })

  it('assembles bounded prompt context from brief, about-you, notes, and active skills only', () => {
    const rootDir = makeTempDir('onda3-context-')
    const service = new OxeAgentsService({ rootDir })
    const agent = service.create({
      name: 'Context Builder',
      brief: 'You are my calm daily engineering companion.'
    })

    service.saveMemory(agent.id, {
      aboutYou: 'Works on Electron + React TypeScript apps.',
      rawNotes: '- Always cite exact file paths\n- Avoid boilerplate\n'
    })
    service.saveSkill(agent.id, {
      name: 'Release Notes',
      description: 'Draft crisp user-facing release notes',
      body: 'Group changes into Added, Fixed, and Security.'
    })
    service.saveSkill(agent.id, {
      slug: 'muted-skill',
      name: 'Muted Skill',
      description: 'Should not appear in prompt context',
      body: 'SECRET_DISABLED_BODY',
      enabled: false
    })

    const context = service.buildAgentPromptContext(agent.id)
    expect(context).toContain('You are my calm daily engineering companion.')
    expect(context).toContain('## About you')
    expect(context).toContain('Works on Electron + React TypeScript apps.')
    expect(context).toContain('## Remembered notes')
    expect(context).toContain('- Always cite exact file paths')
    expect(context).toContain('## Active skills')
    expect(context).toContain('Release Notes')
    expect(context).toContain('Group changes into Added, Fixed, and Security.')
    expect(context).not.toContain('Muted Skill')
    expect(context).not.toContain('SECRET_DISABLED_BODY')
    expect(context.length).toBeLessThanOrEqual(MAX_CUSTOM_AGENT_INSTRUCTIONS_CHARS)

    // Overflow stress test: huge brief + notes + skill must stay <= MAX_CUSTOM_AGENT_INSTRUCTIONS_CHARS
    service.update(agent.id, { brief: 'B'.repeat(12_000) })
    service.saveMemory(agent.id, {
      aboutYou: 'A'.repeat(4_000),
      rawNotes: `- ${'N'.repeat(450)}\n`.repeat(20)
    })
    service.saveSkill(agent.id, {
      slug: 'big-skill',
      name: 'Big Skill',
      description: 'Long procedure',
      body: 'S'.repeat(10_000)
    })

    const clamped = service.buildAgentPromptContext(agent.id)
    expect(clamped.length).toBeLessThanOrEqual(MAX_CUSTOM_AGENT_INSTRUCTIONS_CHARS)
    expect(clamped).toContain('## About you')
    expect(clamped).toContain('## Remembered notes')
  })

  it('defends against path traversal, invalid slugs, Windows reserved names, oversized files, and symlink escapes', () => {
    const rootDir = makeTempDir('onda3-security-')
    const outsideDir = makeTempDir('onda3-outside-')
    const service = new OxeAgentsService({ rootDir })

    // Strict slug validation
    expect(isValidOxeAgentSlug('daily-helper-1')).toBe(true)
    expect(isValidOxeAgentSlug('../escape')).toBe(false)
    expect(isValidOxeAgentSlug('foo/bar')).toBe(false)
    expect(isValidOxeAgentSlug('UPPER')).toBe(false)
    expect(isValidOxeAgentSlug('con')).toBe(false)
    expect(isValidOxeAgentSlug('a'.repeat(61))).toBe(false)
    expect(slugifyOxeAgentName('CON')).toBe('agent-con')

    expect(() => service.create({ name: 'Escape', slug: '../outside' })).toThrow()
    expect(() => service.create({ name: 'Reserved', slug: 'nul' })).toThrow()

    const agent = service.create({ name: 'Safe Agent', brief: 'Safe brief' })
    expect(() => service.saveSkill(agent.id, { slug: '../../evil', name: 'Evil', description: '', body: '' })).toThrow()
    expect(service.deleteSkill(agent.id, '../outside')).toBe(false)
    expect(service.get('../outside')).toBeNull()
    expect(service.delete('../outside')).toBe(false)

    // Oversized BRIEF.md (> 64 KiB) is safely ignored on read
    writeFileSync(join(rootDir, agent.slug, 'BRIEF.md'), 'X'.repeat(MAX_OXE_AGENT_FILE_BYTES + 256), 'utf8')
    expect(service.get(agent.id)?.brief).toBe('')

    // Symlink escape attempts (when OS permits symlink creation)
    const outsideAgentDir = join(outsideDir, 'stolen-agent')
    mkdirSync(outsideAgentDir, { recursive: true })
    writeFileSync(
      join(outsideAgentDir, 'agent.json'),
      JSON.stringify({ id: 'stolen-id', slug: 'symlink-agent', name: 'Stolen', face: { shape: 'caju', color: '#14B88A', eyeStyle: 'curious' }, mode: 'agent', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' })
    )
    const outsideSecret = join(outsideDir, 'secret.md')
    writeFileSync(outsideSecret, 'TOP SECRET OUTSIDE FILE', 'utf8')

    let dirLinkCreated = false
    let fileLinkCreated = false
    try {
      symlinkSync(outsideAgentDir, join(rootDir, 'symlink-agent'), 'dir')
      dirLinkCreated = true
    } catch { /* Windows without Developer Mode may refuse symlinks */ }

    try {
      rmSync(join(rootDir, agent.slug, 'BRIEF.md'), { force: true })
      symlinkSync(outsideSecret, join(rootDir, agent.slug, 'BRIEF.md'), 'file')
      fileLinkCreated = true
    } catch { /* Windows without Developer Mode may refuse symlinks */ }

    if (dirLinkCreated) {
      expect(service.list().some(a => a.slug === 'symlink-agent')).toBe(false)
      expect(service.get('symlink-agent')).toBeNull()
      expect(service.delete('symlink-agent')).toBe(false)
      expect(existsSync(outsideAgentDir)).toBe(true)
    }
    if (fileLinkCreated) {
      expect(service.get(agent.id)?.brief).toBe('')
    }
  })

  it('merges personal OxeAgents into discoverCustomAgents and works with prompt block + read-only clamping', () => {
    const repoDir = makeTempDir('onda3-repo-')
    const homeDir = makeTempDir('onda3-home-')
    const personalDir = join(homeDir, '.oxespace', 'agents')

    // Missing personal directory does not throw and does not create files
    expect(discoverCustomAgents(repoDir, { homeDir })).toEqual([])
    expect(existsSync(personalDir)).toBe(false)

    // Create project agent + two personal agents (one active ask-mode, one archived)
    mkdirSync(join(repoDir, '.oxe', 'agents'), { recursive: true })
    writeFileSync(
      join(repoDir, '.oxe', 'agents', 'architect.md'),
      '---\nname: Project Architect\ndescription: Designs plans\nmode: plan\n---\nPlan first.\n',
      'utf8'
    )

    const service = new OxeAgentsService({ rootDir: personalDir })
    const helper = service.create({
      name: 'Mandacaru Triage',
      role: 'Calm read-only daily advisor',
      brief: 'Summarize status calmly without modifying files.',
      face: { shape: 'mandacaru', color: '#14B88A', eyeStyle: 'calm' },
      model: 'claude-sonnet-4-5',
      mode: 'ask'
    })
    service.addMemoryNote(helper.id, 'Always highlight blockers first')
    service.saveSkill(helper.id, {
      name: 'Standup Digest',
      description: '3-bullet standup summary',
      body: 'Yesterday, Today, Blockers.'
    })

    const archived = service.create({ name: 'Old Bot', brief: 'Archived' })
    service.update(archived.id, { archived: true })

    const discovered = discoverCustomAgents(repoDir, { homeDir, personalAgentsDir: personalDir })
    expect(discovered.map(a => a.id)).toEqual(['architect', 'personal:mandacaru-triage'])

    const personalDef = discovered.find(a => a.id === 'personal:mandacaru-triage')!
    expect(personalDef).toMatchObject({
      id: 'personal:mandacaru-triage',
      name: 'Mandacaru Triage',
      description: 'Calm read-only daily advisor',
      model: 'claude-sonnet-4-5',
      mode: 'ask',
      access: 'read-only',
      source: 'personal',
      sourcePath: '~/.oxespace/agents/mandacaru-triage',
      face: { shape: 'mandacaru', color: '#14B88A', eyeStyle: 'calm' }
    })
    expect(personalDef.instructions).toContain('Summarize status calmly without modifying files.')
    expect(personalDef.instructions).toContain('Always highlight blockers first')
    expect(personalDef.instructions).toContain('Standup Digest')

    // findCustomAgent resolves `personal:<slug>`
    expect(findCustomAgent(repoDir, 'personal:mandacaru-triage', { homeDir })?.name).toBe('Mandacaru Triage')

    // effectiveAdapterConfiguration clamps ask-mode personal agent to read-only (never escalates access)
    const adapterConfig = effectiveAdapterConfiguration(
      { rootPath: repoDir, mode: 'default', customAgentId: 'personal:mandacaru-triage' },
      { mode: 'default', customAgentId: 'personal:mandacaru-triage', access: 'full-access', hooksEnabled: true },
      { homeDir }
    )
    expect(adapterConfig).toMatchObject({
      mode: 'default',
      access: 'read-only',
      hooksEnabled: false
    })

    // buildModeAndAgentPromptBlock injects delimited prompt block with full personal context
    const promptBlock = buildModeAndAgentPromptBlock(
      { rootPath: repoDir, mode: 'default', customAgentId: 'personal:mandacaru-triage' },
      { homeDir }
    )
    expect(promptBlock.readOnly).toBe(true)
    expect(promptBlock.agent?.id).toBe('personal:mandacaru-triage')
    expect(promptBlock.block).toContain('<oxe-mode mode="ask">')
    expect(promptBlock.block).toContain('<oxe-custom-agent id="personal:mandacaru-triage" name="Mandacaru Triage" source="~/.oxespace/agents/mandacaru-triage">')
    expect(promptBlock.block).toContain('Always highlight blockers first')

    // Total discovery cap never exceeds MAX_CUSTOM_AGENTS
    for (let i = 0; i < MAX_CUSTOM_AGENTS; i += 1) {
      writeFileSync(
        join(repoDir, '.oxe', 'agents', `proj-${String(i).padStart(2, '0')}.md`),
        `---\nname: Proj ${i}\n---\nBody ${i}\n`,
        'utf8'
      )
    }
    expect(discoverCustomAgents(repoDir, { homeDir })).toHaveLength(MAX_CUSTOM_AGENTS)
  })

  it('caches list/get with stamp validation, isolates returned clones, and invalidates immediately on writes and external edits', () => {
    const rootDir = makeTempDir('onda3-cache-')
    const service = new OxeAgentsService({ rootDir })

    const created = service.create({ name: 'Cache Bot', brief: 'Initial brief' })
    const firstList = service.list()
    expect(firstList).toHaveLength(1)
    expect(firstList[0].brief).toBe('Initial brief')

    // Mutating returned object must not corrupt cached record
    firstList[0].brief = 'MUTATED_IN_MEMORY'
    firstList[0].memory.notes.push('FAKE_NOTE')
    const secondList = service.list()
    expect(secondList[0].brief).toBe('Initial brief')
    expect(secondList[0].memory.notes).toEqual([])

    // UUID lookup uses idToSlug index and returns fresh clone
    expect(service.get(created.id)?.brief).toBe('Initial brief')

    // Mutations invalidate cache immediately
    service.update(created.id, { brief: 'Updated brief' })
    expect(service.list()[0].brief).toBe('Updated brief')

    service.addMemoryNote(created.id, 'Remembered fact')
    expect(service.get(created.id)?.memoryCount).toBe(1)

    service.saveSkill(created.id, { name: 'Quick Check', description: 'Checks', body: 'Run checks' })
    expect(service.get(created.id)?.skillsCount).toBe(1)

    // External disk edit is detected via file stamp without manual invalidation
    writeFileSync(join(rootDir, created.slug, 'BRIEF.md'), 'Externally edited brief with new size\n', 'utf8')
    expect(service.get(created.id)?.brief).toBe('Externally edited brief with new size')

    // Delete invalidates cache immediately
    expect(service.delete(created.id)).toBe(true)
    expect(service.list()).toEqual([])
    expect(service.get(created.id)).toBeNull()
  })
})

describe('Personal agent capacity and consistency', () => {
  it.each([49, 50, 51])('resolves the selected profile with %i project definitions', count => {
    const rootPath = makeTempDir('agent-project-')
    const dir = join(rootPath, '.oxe', 'agents')
    mkdirSync(dir, { recursive: true })
    for (let i = 0; i < count; i++) writeFileSync(join(dir, 'proj-' + i + '.md'), '---\nname: Project ' + i + '\n---\nProject body')
    const rootDir = makeTempDir('agent-personal-')
    const service = new OxeAgentsService({ rootDir })
    service.create({ name: 'Alpha' })
    const agent = service.create({ name: 'Zulu', brief: 'Only personal', mode: 'ask' })
    const options = { includeUser: false, personalAgentsDir: rootDir }
    const thread = { rootPath, mode: 'default' as const, customAgentId: 'personal:zulu' }
    expect(discoverCustomAgents(rootPath, options)).toHaveLength(MAX_CUSTOM_AGENTS)
    const turn = buildModeAndAgentPromptBlock(thread, options)
    expect(turn.block).toContain('Only personal')
    expect(turn.readOnly).toBe(true)
    expect(findCustomAgent(rootPath, thread.customAgentId, { ...options, includePersonal: false })).toBeNull()
    service.update(agent.id, { archived: true })
    expect(findCustomAgent(rootPath, thread.customAgentId, options)).toBeNull()
    expect(() => buildModeAndAgentPromptBlock(thread, options)).toThrow(/unavailable/)
  })

  it('reflects saved instructions in all open roots before discovery timeout', () => {
    const rootDir = makeTempDir('agent-cache-')
    const service = new OxeAgentsService({ rootDir })
    const agent = service.create({ name: 'Caju', brief: 'first' })
    const options = { includeUser: false, personalAgentsDir: rootDir }
    const roots = [makeTempDir('agent-root-a-'), makeTempDir('agent-root-b-')]
    for (const root of roots) expect(discoverCustomAgents(root, options)[0].instructions).toBe('first')
    service.update(agent.id, { brief: 'second' })
    for (const rootPath of roots) {
      expect(discoverCustomAgents(rootPath, options)[0].instructions).toBe('second')
      expect(buildModeAndAgentPromptBlock({ rootPath, mode: 'default', customAgentId: 'personal:caju' }, options).block).toContain('second')
    }
  })

  it('rejects oversized serialized files before exposing new or partially updated profiles', () => {
    const rootDir = makeTempDir('agent-bounds-')
    const service = new OxeAgentsService({ rootDir })
    const max = MAX_OXE_AGENT_FILE_BYTES
    for (const size of [max, max + 1]) {
      expect(() => service.create({ name: 'Caju', brief: 'x'.repeat(size) })).toThrow(/maximum/)
      expect(existsSync(join(rootDir, 'caju'))).toBe(false)
    }
    const agent = service.create({ name: 'Caju', brief: 'x'.repeat(max - 1) })
    expect(agent.slug).toBe('caju')
    expect(() => service.update(agent.id, {
      name: 'Other', brief: 'partial', memory: { facts: Array(131).fill('x'.repeat(500)) }
    })).toThrow(/maximum/)
    expect(() => service.saveMemory(agent.id, { rawNotes: 'partial', aboutYou: 'á'.repeat(max) })).toThrow(/maximum/)
    service.invalidateCache()
    expect(service.get(agent.id)).toMatchObject({ name: 'Caju', brief: agent.brief, memory: { rawNotes: '' } })
  })

  it('requires explicit editing when two skill names normalize to the same slug', () => {
    const service = new OxeAgentsService({ rootDir: makeTempDir('agent-skills-') })
    const { id } = service.create({ name: 'Caju' })
    const skill = service.saveSkill(id, { name: 'Lição', description: '', body: 'first' })
    expect(() => service.saveSkill(id, { name: 'Licao', description: '', body: 'second' })).toThrow(/already exists/)
    expect(() => service.update(id, { skills: [] })).toThrow(/saveSkill/)
    expect(service.listSkills(id)[0].body).toBe('first')
    expect(service.saveSkill(id, { name: 'Licao', description: '', slug: skill.slug, body: 'edited' }).body).toBe('edited')
  })
})
