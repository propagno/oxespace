import type { ToolEntry } from './tool-registry'

/**
 * Historical comparison for clients projecting name, description and input schema.
 * verify:mcp separately measures all advertised fields, including outputSchema.
 */
export function toolDefinitionChars(registry: readonly ToolEntry[], names: readonly string[]): number {
  return JSON.stringify(registry.map(entry => entry.descriptor).filter(descriptor => names.includes(descriptor.name))
    .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))).length
}

/** The fixed cost on demand: with tool search, a client sees only the names until it loads a definition. */
export function toolNameChars(names: readonly string[]): number {
  return names.length ? JSON.stringify(names).length : 0
}
