import { ipcMain } from 'electron'
import { IPC_CHANNELS } from '../../../shared/types/ipc'
import type { AgentCreditsInput } from '../../../shared/types/agentCredits'
import { AgentCreditsService, type ResolveAccountDir } from '../services/agentCredits'
import { parseRecord, parseToken } from './ipc-guards'

/**
 * Renderer-facing IPC for the per-provider usage/credits counter.
 *   - `agent-credits:get` — quota snapshot for a given provider (Claude/Codex/Antigravity) and optional accountId.
 */
export function registerAgentCreditsIpc(serviceOrResolver?: AgentCreditsService | ResolveAccountDir): AgentCreditsService {
  const service = typeof serviceOrResolver === 'function'
    ? new AgentCreditsService(undefined, serviceOrResolver)
    : (serviceOrResolver ?? new AgentCreditsService())
  ipcMain.handle(IPC_CHANNELS.agentCredits.get, (event, value: unknown) => {
    const input = parseRecord(value, 'Usage request')
    const accountId = input.accountId === undefined || input.accountId === null
      ? undefined
      : parseToken(input.accountId, 'Account ID', 120)
    // The renderer's chips poll this (OXE-516): an unforced ask never waits on a slow source.
    return service.getCredits(
      parseToken(input.provider, 'Provider', 40) as AgentCreditsInput['provider'],
      input.force === true,
      true,
      accountId
    )
  })
  return service
}
