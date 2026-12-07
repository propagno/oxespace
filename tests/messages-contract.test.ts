import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import en from '../shared/locales/en/main.json'
import ptBR from '../shared/locales/pt-BR/main.json'
import { isMainMessage, isMessageCode, MAIN_MESSAGE_ERROR_TAG, mainMessage, MESSAGE_CODES, messageFromError, messageKey, messageValues, type MessageCode } from '../shared/messages'
import { ACTIVITY_REFUSALS } from '../shared/types/activity'
import { APPROVAL_REFUSALS } from '../shared/types/approvals'
import { REMOTE_PAIRING_FAILURE_REASONS } from '../shared/types/remote'
import { MCP_TOOL_RULE_REFUSAL_CODES } from '../shared/types/mcp-tools'
import { THREAD_PENDING_REFUSALS } from '../shared/types/thread'
import { THREAD_SECTIONS_REFUSALS } from '../shared/types/thread-sections'
import { WORKSPACE_ROOT_REFUSALS } from '../shared/types/workspace'

const lookup = (catalog: unknown, key: string): unknown => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], catalog)
const placeholders = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]).sort()

/** The parameter names each code carries, as the catalog must interpolate them. */
const PARAMETERS: Record<MessageCode, string[]> = {
  'mcp.quarantine.changed': ['tools'],
  'mcp.quarantine.added': ['tools'],
  'mcp.quarantine.removed': ['tools'],
  'mcp.quarantine.configChanged': [],
  'mcp.toolRule.confirmLevel': ['tool'],
  'mcp.toolRule.locked': ['tool'],
  'mcp.toolRule.invalidPolicy': [],
  'thread.request.notPending': [],
  'thread.request.staleGeneration': [],
  'thread.request.alreadyResponding': [],
  'thread.request.unanswered': [],
  'thread.request.guardedDecision': [],
  'thread.protectedConfig.instructions': ['path'],
  'thread.protectedConfig.mcp': ['path'],
  'thread.protectedConfig.hooks': ['path'],
  'thread.protectedConfig.git': ['path'],
  'thread.protectedConfig.policy': ['path'],
  'thread.protectedConfig.warning': [],
  'thread.protectedConfig.rewritesTracked': ['command'],
  'app.connectivity.offline': [],
  'ipc.sender.refused': [],
  'thread.side.unavailable': [],
  'thread.side.noSession': [],
  'thread.side.closed': [],
  'thread.side.invalidInput': [],
  'thread.invalidInput': [],
  'thread.command.windowOnly': [],
  'thread.notFound': [],
  'thread.place.gone': [],
  'thread.place.notEvidence': [],
  'thread.place.outside': [],
  'thread.place.noDrift': [],
  'thread.place.busy': [],
  'thread.place.dirty': [],
  'thread.place.detached': [],
  'thread.place.branchGone': ['branch'],
  'thread.place.stale': [],
  'thread.place.notTask': [],
  'thread.place.restoreGone': [],
  'thread.place.confirm': [],
  'thread.agent.scriptUnsupported': [],
  'thread.agent.nativeMissing': [],
  'activity.invalid': [],
  'activity.tooMany': ['max'],
  'activity.titleTooLong': ['max'],
  'activity.detailTooLong': ['max'],
  'activity.hiddenCharacters': [],
  'activity.future': [],
  'activity.secret': [],
  'thread.sections.invalid': [],
  'thread.sections.tooMany': ['assignments', 'sections'],
  'thread.sections.nameEmpty': [],
  'thread.sections.nameTooLong': ['max'],
  'thread.sections.nameHidden': [],
  'thread.sections.nameDuplicate': ['name'],
  'thread.sections.unknownWorkspace': [],
  'agents.resume.sessionMissing': [],
  'agents.resume.otherAgent': [],
  'agents.resume.launchOverride': [],
  'agents.resume.blocked': [],
  'agents.resume.disabled': [],
  'agents.resume.startedFresh': [],
  'agents.resume.failedToLoad': [],
  'agents.resume.bypassWithheld': [],
  'agents.session.notFound': [],
  'incident.window.crashed': [],
  'incident.window.rendererGone': [],
  'incident.window.rendererError': [],
  'incident.ipc.handlerFailed': [],
  'incident.ipc.validationRejected': [],
  'incident.ipc.senderRefused': [],
  'incident.agent.startFailed': [],
  'incident.mcp.quarantined': [],
  'incident.mcp.toolGroupOff': [],
  'incident.database.busy': [],
  'incident.oxequery.timeout': [],
  'incident.oxequery.restartDeferred': [],
  'incident.updater.failed': [],
  'incident.interaction.overBudget': [],
  'incident.app.journalReset': [],
  'incident.app.closeUnanswered': [],
  'incident.app.closeRendererGone': [],
  'incident.app.closeGuardFailed': [],
  'incident.window.externalRefused': [],
  'incident.window.externalRateLimited': [],
  'incident.window.externalOpenFailed': [],
  'incident.window.openDenied': [],
  'incident.window.navigationDenied': [],
  'diagnostics.bundle.fileTooLarge': [],
  'diagnostics.bundle.tooLarge': [],
  'bundle.file.snapshot': [],
  'bundle.file.incidents': [],
  'bundle.file.logTail': [],
  'bundle.file.runtime': [],
  'bundle.file.performance': [],
  'bundle.file.versions': [],
  'bundle.file.configuration': [],
  'linear.worktree.exists': ['issue', 'path'],
  'worktree.cleanup.notRemovable': [],
  'worktree.removed': ['path'],
  'worktree.archive.notApproved': [],
  'worktree.archive.failedDismissed': [],
  'worktree.branch.deleted': ['branch'],
  'worktree.branch.kept': ['branch'],
  'worktree.remove.notFound': [],
  'worktree.remove.busy': ['reason'],
  'worktree.remove.locked': ['reason'],
  'worktree.remove.dirty': ['count'],
  'worktree.remove.failed': [],
  'worktree.remove.defaultBranch': ['branch'],
  'worktree.remove.branchInUse': ['branch'],
  'worktree.remove.unmergedBranch': ['branch'],
  'worktree.cleanup.blocked': ['reasons'],
  'worktree.cleanup.needsConfirmation': ['reasons'],
  'worktree.created': ['branch', 'path'],
  'worktree.createdFrom': ['base', 'branch', 'path'],
  'worktree.setup.notApproved': [],
  'worktree.setup.complete': [],
  'worktree.setup.failed': ['exitCode'],
  'worktree.setup.unverified': [],
  'worktree.copyFiles.copied': ['count'],
  'worktree.copyFiles.outsideRepo': ['patterns'],
  'worktree.copyFiles.overLimit': ['files', 'maxFiles', 'maxMegabytes', 'megabytes'],
  'worktree.copyFiles.tooComplex': ['patterns'],
  'worktree.copyFiles.excludeReserved': ['patterns'],
  'worktree.copyFiles.ignoreCheckFailed': [],
  'worktree.copyFiles.notIgnored': ['paths'],
  'worktree.copyFiles.searchTooLarge': ['limit'],
  'worktree.copyFiles.notOverwritten': ['paths'],
  'worktree.copyFiles.notFollowed': ['paths'],
  'worktree.copyFiles.failed': ['paths'],
  'worktree.copyFiles.sensitiveOptInRequired': ['paths'],
  'worktree.sharedDirs.linked': ['count'],
  'worktree.sharedDirs.trackedInGit': ['paths'],
  'worktree.sharedDirs.ignoreCheckFailed': [],
  'mcp.signIn.waiting': [],
  'mcp.server.quarantined': [],
  'mcp.server.untrusted': [],
  'mcp.toolGroups.unknownProject': [],
  'mcp.toolGroups.invalidYaml': [],
  'mcp.toolGroups.notMapping': [],
  'mcp.toolGroups.inlineThread': [],
  'mcp.toolGroups.unsafeEdit': [],
  'project.file.changedMeanwhile': ['file'],
  'approvals.title.policyChange': [],
  'approvals.title.policyChangeUser': [],
  'approvals.title.policyChangeManaged': [],
  'approvals.summary.policyChange.widened': ['file'],
  'approvals.summary.policyChange.deleted': ['file'],
  'approvals.summary.policyChange.invalid': ['file'],
  'approvals.summary.policyChange.tooLarge': ['file', 'max'],
  'approvals.summary.policyChange.worktree': ['file', 'worktree'],
  'approvals.summary.policyChange.partial': ['file'],
  'approvals.option.allowPolicy': [],
  'approvals.textLabel.policyChange': [],
  'approvals.note.policy.denyRemoved': ['rule'],
  'approvals.note.policy.allowAdded': ['rule'],
  'approvals.note.policy.groupRaised': ['from', 'group', 'to'],
  'approvals.note.policy.ruleEdited': ['from', 'to'],
  'approvals.note.policy.denyAdded.applied': ['rule'],
  'approvals.note.policy.denyAdded.waiting': ['rule'],
  'approvals.note.policy.allowRemoved.applied': ['rule'],
  'approvals.note.policy.allowRemoved.waiting': ['rule'],
  'approvals.note.policy.groupLowered': ['from', 'group', 'to'],
  'approvals.note.policy.reordered': ['count'],
  'approvals.note.policy.more': ['count'],
  'approvals.note.policy.notSplit': [],
  'approvals.note.policy.stillAccepted': [],
  'approvals.note.policy.allowEffect': [],
  'approvals.note.policy.noText': [],
  'approvals.note.policy.problem': ['problem'],
  'approvals.note.policy.usable': ['tools'],
  'approvals.note.policy.usableMore': ['more', 'tools'],
  'approvals.note.policy.committedDeny': ['rule'],
  'approvals.note.policy.committedOff': ['group'],
  'approvals.note.policy.matchesBranch': ['branch'],
  'approvals.title.policyFirstSight': [],
  'approvals.summary.policyFirstSight': [],
  'approvals.summary.policyFirstSightLost': [],
  'policy.firstSight.enforced': [],
  'approvals.note.policy.committed': [],
  'approvals.note.policy.uncommitted': [],
  'approvals.note.policy.liveSessions': ['count'],
  'approvals.note.policy.managedNotProtected': [],
  'policy.narrowed': ['file'],
  'policy.result.kept': [],
  'policy.result.applied': [],
  'policy.change.pending': [],
  'policy.change.baseChanged': [],
  'policy.change.notPending': [],
  'policy.change.notApplicable': [],
  'incident.policy.changedOutside': [],
  'github.cli.missing': [],
  'git.base.unresolved': ['base'],
  'git.base.maybeStale': ['branch'],
  'git.fetch.needsPerson': [],
  'git.person.refused': ['keys'],
  'git.hooks.skipped': [],
  'oxe.status.unreadable': [],
  'oxe.dashboard.timeout': [],
  'memory.disabled': [],
  'memory.unavailable': [],
  'memory.runtimeUnavailable': [],
  'thread.commands.configure': [],
  'thread.commands.busy': [],
  'thread.commands.claudeFailed': [],
  'thread.commands.codexFailed': [],
  'thread.commands.antigravityFailed': [],
  'thread.capability.readOnly': [],
  'thread.capability.mcpReadOnly': [],
  'thread.observe.unsupported': [],
  'thread.observe.changed': [],
  'thread.queue.deliveryUnconfirmed': [],
  'thread.steer.unavailable': [],
  'commandBar.skill.notEnabled': ['name'],
  'commandBar.skill.noAgent': [],
  'commandBar.args.control': [],
  'commandBar.request.otherWorkspace': [],
  'commandBar.request.none': [],
  'oxequery.edit.readOnly': [],
  'oxequery.edit.notTable': [],
  'oxequery.edit.noKey': [],
  'oxequery.test.connected': [],
  'oxequery.startFailed': ['reason'],
  'oxequery.sql.copyProgram': [],
  'oxequery.sql.doBlock': [],
  'oxequery.sql.callProcedure': [],
  'oxequery.sql.destructiveInside': ['keyword', 'statement'],
  'oxequery.sql.rowLock': [],
  'oxequery.sql.sessionRole': [],
  'oxequery.sql.tableLock': [],
  'oxequery.session.busy': [],
  'oxequery.session.limit': ['limit'],
  'oxequery.session.agentTransaction': [],
  'oxequery.mongo.confirmName': [],
  'oxequery.mongo.confirm': [],
  'oxequery.mongo.production': [],
  'oxequery.mongo.deletes': [],
  'oxequery.sql.ambiguousEscape': [],
  'oxepod.startFailed': ['reason'],
  'remote.port.privileged': ['port'],
  'remote.port.inUse': ['port'],
  'remote.network.noPrivateInterface': [],
  'remote.certificate.failed': [],
  'remote.keyring.missing': [],
  'remote.storage.unavailable': [],
  'remote.pairing.failed': ['reason'],
  'remote.gateway.offline': [],
  'remote.pairing.limit': ['max'],
  'remote.pairing.noVpn': [],
  'remote.device.notFound': [],
  'remote.device.invalidName': ['max'],
  'remote.device.reservedName': [],
  'remote.desktop.invalidName': ['max'],
  'remote.desktop.reservedName': [],
  'remote.pane.invalid': [],
  'workspace.root.empty': [],
  'workspace.root.notAbsolute': ['path'],
  'workspace.root.notFound': ['path'],
  'workspace.root.taken': ['path'],
  'workspace.root.notDirectory': ['path'],
  'workspace.root.unreadable': ['path'],
  'approvals.title.agent': [],
  'approvals.title.oxequery': [],
  'approvals.title.previewAutomation': [],
  'approvals.title.crash': [],
  'approvals.summary.mcpConfirm': ['action', 'target', 'tool'],
  'approvals.summary.oxequery.read': [],
  'approvals.summary.oxequery.write': [],
  'approvals.summary.oxequery.action': [],
  'approvals.summary.preview.closeTab': [],
  'approvals.summary.preview.click': [],
  'approvals.summary.preview.fill': [],
  'approvals.summary.preview.navigate': [],
  'approvals.summary.preview.pressKey': [],
  'approvals.summary.preview.scroll': [],
  'approvals.summary.preview.uploadFile': [],
  'approvals.summary.preview.other': ['action'],
  'approvals.summary.crash': [],
  'approvals.requester.pane': ['agent', 'pane'],
  'approvals.requester.paneProcess': ['pane', 'process'],
  'approvals.requester.conversation': ['agent', 'conversation'],
  'approvals.requester.unknownPane': ['pane'],
  'approvals.requester.unknownConversation': ['conversation'],
  'approvals.requester.mcpServer': ['server'],
  'approvals.requester.app': [],
  'approvals.requester.preview': [],
  'approvals.option.deny': [],
  'approvals.option.allowOnce': [],
  'approvals.option.allowOriginSession': ['origin'],
  'approvals.option.allowSessionReads': [],
  'approvals.option.allowSessionWorkspaceReads': [],
  'approvals.option.closeTab': [],
  'approvals.option.restart': [],
  'approvals.option.keepWorking': [],
  'approvals.note.sql.removes': ['statement'],
  'approvals.note.sql.noWhere': ['statement'],
  'approvals.note.sql.alterDrop': [],
  'approvals.note.sql.withNoWhere': ['statement'],
  'approvals.note.sql.explainAnalyze': [],
  'approvals.note.sql.selectInto': [],
  'approvals.note.sql.notReadOnly': ['statement'],
  'approvals.note.sql.outsideReach': ['calls'],
  'approvals.note.production': [],
  'approvals.note.mongo.deletes': ['count'],
  'approvals.note.mongo.changes': ['count'],
  'approvals.note.mongo.emptyFilter': [],
  'approvals.note.agent.actsOnPrompt': [],
  'approvals.note.agent.turnStopped': [],
  'approvals.note.agent.unknownState': [],
  'approvals.note.workspace.crossRead': ['source', 'target'],
  'approvals.note.thread.actsOnMessage': [],
  'approvals.note.skill.followed': [],
  'approvals.note.automation.runsAlone': [],
  'approvals.note.preview.notLocal': [],
  'approvals.note.worktree.folderDeleted': [],
  'approvals.note.worktree.forceDiscards': [],
  'approvals.note.git.branchShared': [],
  'approvals.note.checkpoint.replaces': [],
  'approvals.note.github.autoMerge': [],
  'approvals.note.github.releasePublic': [],
  'approvals.note.textCut': ['max'],
  'approvals.note.crash': [],
  'approvals.note.hiddenCharacters': [],
  'approvals.note.nativeCriticalDenyOnly': [],
  'approvals.notify.waiting': [],
  'approvals.unavailable': [],
  'approvals.expired': [],
  'approvals.refused.notPending': [],
  'approvals.refused.staleGeneration': [],
  'approvals.refused.alreadyAnswered': [],
  'approvals.refused.unknownOption': [],
  'approvals.refused.alreadyReported': [],
  'approvals.refused.tooSoon': [],
  'approvals.refused.notShown': [],
  'approvals.denied.queueFull': ['max'],
  'approvals.denied.timeout': [],
  'approvals.denied.cancelled': [],
  'approvals.denied.tooLong': ['max'],
  'approvals.denied.accessCeiling': ['effective', 'required'],
  'approvals.alwaysAllow.notOffered': [],
  'approvals.alwaysAllow.invalidSettings': [],
  'approvals.alwaysAllow.outsideProject': [],
  'permissions.production.readOnly': [],
  'permissions.policy.readOnly': [],
  'permissions.access.invalid': [],
  'permissions.notFound': [],
  'permissions.undo.expired': [],
  'notify.prefix.pane': ['agent', 'pane', 'title'],
  'notify.prefix.conversation': ['agent', 'conversation', 'title'],
  'notify.prefix.unknownPane': ['pane', 'title'],
  'notify.prefix.unknownConversation': ['conversation', 'title'],
  'notify.refused.reservedName': ['name'],
  'notify.refused.rateLimit': ['perMinute'],
  'notify.agentNeedsYou': ['agent'],
  'notify.requestsNeedYou': ['count'],
  'notify.requestBody': ['pane', 'risk'],
  'agents.name.reserved': ['name'],
  'agents.request.approval': [],
  'agents.request.question': [],
  'agents.request.permissions': [],
  'agents.request.elicitation': [],
  'agents.request.tool': [],
  'agents.request.pane': [],
  'agents.source.unavailable': ['source'],
  'delegation.requester.live': [],
  'delegation.branchNameRequired': [],
  'delegation.invalidBranchRef': ['branch'],
  'delegation.unknownBranchPlaceholder': ['placeholder'],
  'delegation.branchReferenceRequired': [],
  'delegation.branchAlreadyCheckedOut': ['branch', 'path'],
  'delegation.destinationMustBeIsolated': [],
  'delegation.worktreeUnavailable': [],
  'delegation.worktreeHasLocalChanges': [],
  'delegation.branchNotFound': ['branch'],
  'delegation.branchAlreadyExists': ['branch'],
  'delegation.sameProjectNoRoute': [],
  'delegation.crossProjectConsentRequired': [],
  'delegation.enableSettingsFirst': [],
  'delegation.previewExpired': [],
  'delegation.previewChanged': [],
  'delegation.branchOwnedByDelegation': ['branch'],
  'delegation.conversationStopped': [],
  'delegation.appRestarted': [],
  'delegation.operationUnconfirmed': [],
  'app.openIn.outsideRoot': [],
  'app.openIn.notFound': ['path'],
  'app.openIn.notAFile': ['editor'],
  'app.openIn.unknownTarget': [],
  'app.openIn.editorMissing': ['editor'],
  'app.openIn.launchFailed': ['editor'],
  'app.openIn.revealFailed': [],
  'preview.capture.devtools': [],
  'preview.capture.busy': [],
  'parity.notAvailable': ['provider'],
  'hostsProxy.portInUse': ['port'],
  'hostsProxy.failed': [],
  'hostsProxy.userProxy': []
}

describe('C3 message codes', () => {
  it('lists every code once', () => {
    expect(new Set(MESSAGE_CODES).size).toBe(MESSAGE_CODES.length)
    expect([...MESSAGE_CODES].sort()).toEqual(Object.keys(PARAMETERS).sort())
  })

  it.each([['en', en], ['pt-BR', ptBR]] as const)('has words for every code in %s, with the parameters it carries', (_language, catalog) => {
    for (const code of MESSAGE_CODES) {
      const text = lookup(catalog, messageKey(code))
      expect(typeof text, code).toBe('string')
      expect(placeholders(text as string), code).toEqual(PARAMETERS[code])
    }
  })

  it('keeps catalog keys under messages.* to codes that exist', () => {
    const leaves = (node: unknown, path: string[]): string[] => typeof node === 'string' ? [path.join('.')] : Object.entries(node as object).flatMap(([key, child]) => leaves(child, [...path, key]))
    // A plural form (`<code>_one`, `_many`, `_other`…, B7.4) belongs to its code; the code itself keeps a plain form.
    const code = (key: string) => key.replace(/_(zero|one|two|few|many|other)$/, '')
    for (const catalog of [en, ptBR]) expect(leaves(catalog.messages, []).filter(key => !isMessageCode(code(key)))).toEqual([])
  })

  it('gives every refusal of a pending answer its own code', () => {
    for (const refusal of THREAD_PENDING_REFUSALS) expect(isMessageCode(`thread.request.${refusal}`), refusal).toBe(true)
  })

  it('gives every refusal of an activity call its own code', () => {
    for (const refusal of ACTIVITY_REFUSALS) expect(isMessageCode(`activity.${refusal}`), refusal).toBe(true)
  })

  it('gives every refusal of a sections save its own code', () => {
    for (const refusal of THREAD_SECTIONS_REFUSALS) expect(isMessageCode(`thread.sections.${refusal}`), refusal).toBe(true)
  })

  it('gives every refusal of a workspace root its own code', () => {
    for (const refusal of WORKSPACE_ROOT_REFUSALS) expect(isMessageCode(`workspace.root.${refusal}`), refusal).toBe(true)
  })

  it('gives every refusal of an approval answer its own code', () => {
    for (const refusal of APPROVAL_REFUSALS) expect(isMessageCode(`approvals.refused.${refusal}`), refusal).toBe(true)
  })

  it('gives every refusal of a tool rule a code (B7.3)', () => {
    for (const refusal of MCP_TOOL_RULE_REFUSAL_CODES) expect(isMessageCode(refusal), refusal).toBe(true)
  })

  it('accepts a code with parameters and rejects anything else', () => {
    expect(isMainMessage(mainMessage('mcp.quarantine.added', { tools: ['search'] }))).toBe(true)
    for (const value of [null, 'mcp.quarantine.added', { code: 'mcp.quarantine.added' }, { code: 'made.up', params: {} }, { code: 'app.connectivity.offline', params: [] }]) {
      expect(isMainMessage(value), JSON.stringify(value)).toBe(false)
    }
  })

  it.each([['en', en], ['pt-BR', ptBR]] as const)('words every reason a pairing can fail for in %s, through the nested key', (_language, catalog) => {
    const text = lookup(catalog, messageKey('remote.pairing.failed')) as string
    const nested = /^\$t\((\w+)\.\{\{reason\}\}\)$/.exec(text)
    expect(nested, text).not.toBeNull()
    const words = (catalog as Record<string, unknown>)[nested![1]] as Record<string, unknown>
    expect(Object.keys(words).sort()).toEqual([...REMOTE_PAIRING_FAILURE_REASONS].sort())
    for (const reason of REMOTE_PAIRING_FAILURE_REASONS) expect(typeof words[reason] === 'string' && (words[reason] as string).length > 0, reason).toBe(true)
  })

  it('reads a code after the fixed marker, also inside the text Electron passes across invoke', () => {
    const message = mainMessage('remote.pairing.limit', { max: 5 })
    const text = `Too many devices${MAIN_MESSAGE_ERROR_TAG}${JSON.stringify(message)}`
    expect(MAIN_MESSAGE_ERROR_TAG).toBe(' #c3 ')
    expect(messageFromError(new Error(text))).toEqual(message)
    expect(messageFromError(`Error invoking remote method 'remote:start-pairing': MainMessageError: ${text}`)).toEqual(message)
    expect(messageFromError({ message: text })).toEqual(message)
  })

  it('finds no code in a plain error, a forged tag or anything else', () => {
    for (const value of [new Error('Unknown device'), new Error(`x${MAIN_MESSAGE_ERROR_TAG}{"code":"made.up","params":{}}`), new Error(`x${MAIN_MESSAGE_ERROR_TAG}{not json`), null, undefined, 42, {}]) {
      expect(messageFromError(value)).toBeNull()
    }
  })

  it('joins list parameters the way each language writes them', () => {
    const message = mainMessage('mcp.quarantine.changed', { tools: ['search', 'fetch', 'write'] })
    expect(messageValues(message, 'en')).toEqual({ tools: 'search, fetch, and write' })
    expect(messageValues(message, 'pt-BR')).toEqual({ tools: 'search, fetch e write' })
  })
})

describe('an option that lowers protection is never suggested on screen (DESIGN #478)', () => {
  it('no catalog string and no secret-storage refusal names OXESPACE_ALLOW_WEAK_SECRETS', () => {
    for (const file of ['en', 'pt-BR'].flatMap(language => ['main', 'common', 'settings'].map(ns => `shared/locales/${language}/${ns}.json`))) {
      expect(readFileSync(file, 'utf8'), file).not.toContain('OXESPACE_ALLOW_WEAK_SECRETS')
    }
    const cipher = readFileSync('electron/main/services/oxequery/secret-cipher.ts', 'utf8')
    expect(cipher.match(/return '[^']*'/g)?.join(' ')).not.toContain('OXESPACE_ALLOW_WEAK_SECRETS')
  })
})
