import { expect, it } from 'vitest'
import type { ThreadCapability } from '../../shared/types/thread'
import { composerCapabilities } from '../../src/components/Threads/composerCapabilities'

const enabled: ThreadCapability = { availability: 'supported', implemented: true, authorized: true, enabled: true, verified: 'fixture' }
const supported = { attachments: enabled, projectChanges: enabled, slashCommands: enabled, mcp: enabled, mcpManagement: enabled }
const api = {
  thread: { configure: () => {}, attach: () => {} },
  mcp: { list: () => {}, listResources: () => {}, readResource: () => {} }
} as unknown as typeof window.oxe

it('separates bridge availability from the permissions of this conversation', () => {
  expect(composerCapabilities(supported, api)).toEqual({
    images: true, upload: true, changes: true, tools: true, resources: true, manage: true, commands: true
  })
  expect(composerCapabilities(supported, {} as typeof window.oxe)).toMatchObject({
    images: false, upload: false, tools: false, resources: false, manage: false
  })
  const legacy = composerCapabilities(undefined, api)
  expect(legacy.upload).toBe(true)
  expect(composerCapabilities({ ...supported, mcp: { ...enabled,
    messageCode: { code: 'thread.capability.mcpReadOnly', params: {} }
  } }, api)).toMatchObject({ tools: false, resources: false, manage: false })
})

it.each([{ enabled: false }, { implemented: false }, { authorized: false }, { availability: 'unavailable' as const }])(
  'keeps unavailable actions out of the composer when %o', restriction => {
    const off = { ...enabled, ...restriction }
    expect(composerCapabilities({ attachments: off, projectChanges: off, slashCommands: off, mcpManagement: off }, api)).toEqual({
      images: false, upload: false, changes: false, tools: false, resources: false, manage: false, commands: false
    })
  }
)
