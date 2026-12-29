import type { ThreadCapability, ThreadCapabilityManifest } from '../../../shared/types/thread'

/** Older conversations have no manifest. Explicit restrictions always take precedence. */
export function canOffer(feature?: ThreadCapability): boolean {
  return !feature || (feature.authorized && feature.enabled && feature.implemented && feature.availability !== 'unavailable')
}

export function composerCapabilities(features: ThreadCapabilityManifest['features'] | undefined, bridge: typeof window.oxe) {
  const mcp = bridge?.mcp
  const hasServers = typeof mcp?.list === 'function'
  const manage = canOffer(features?.mcpManagement) && canOffer(features?.mcp)
    && features?.mcp?.messageCode?.code !== 'thread.capability.mcpReadOnly'
  const images = canOffer(features?.attachments)
  return {
    images: images && (!features || Boolean(bridge?.thread?.attach)),
    upload: images && typeof bridge?.thread?.attach === 'function',
    changes: canOffer(features?.projectChanges),
    commands: canOffer(features?.slashCommands),
    tools: manage && hasServers && typeof bridge?.thread?.configure === 'function',
    resources: manage && hasServers && typeof mcp?.listResources === 'function' && typeof mcp?.readResource === 'function',
    manage: manage && (!features || hasServers)
  }
}
