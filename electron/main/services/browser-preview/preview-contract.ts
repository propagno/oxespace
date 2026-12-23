/** Public input contract. The client never chooses an execution, a frame URL or a script. */
export const legacyActions = [
  'inspect',
  'status',
  'console',
  'network',
  'downloads',
  'tabs',
  'newTab',
  'selectTab',
  'closeTab',
  'click',
  'hover',
  'fill',
  'navigate',
  'wait',
  'scroll',
  'pressKey',
  'uploadFile'
] as const
export const mediaActions = ['mediaState', 'mediaPlay', 'mediaPause', 'mediaSeek'] as const
export const interactionActions = [
  'operationResult',
  'locate',
  'waitFor',
  'selectOption',
  'scrollElement',
  'drag'
] as const
export type ExtendedAction = (typeof mediaActions)[number] | (typeof interactionActions)[number]
export type PreviewAction = (typeof legacyActions)[number] | ExtendedAction
export interface ExtensionInput {
  targetToken?: string
  operationId?: string
  defer?: boolean
  seconds?: number
  role?: string
  name?: string
  option?: string
  destinationRef?: string
  condition?: 'visible' | 'hidden' | 'enabled'
}
export function enabledActions(): ExtendedAction[] {
  const value = process.env.OXESPACE_BROWSER_AUTOMATION
  // Only an absent override or explicit opt-in enables the full set. Unknown overrides fail closed.
  if (value === undefined || value === '1') return [...mediaActions, ...interactionActions]
  return value === 'media' ? [...mediaActions] : []
}
export function isExtension(action: string): action is ExtendedAction {
  return [...mediaActions, ...interactionActions].some((key) => key === action)
}
export const extensionRead = (action: string): boolean =>
  ['operationResult', 'mediaState', 'locate', 'waitFor'].includes(action)
const extensionFields = {
  targetToken: { type: 'string', maxLength: 64 },
  operationId: { type: 'string', maxLength: 80 },
  defer: { type: 'boolean' },
  seconds: { type: 'number', minimum: 0 },
  role: { type: 'string', maxLength: 64 },
  name: { type: 'string', maxLength: 120 },
  option: { type: 'string', maxLength: 200 },
  destinationRef: { type: 'string' },
  condition: { enum: ['visible', 'hidden', 'enabled'] }
}
export function previewSchema() {
  const enabled = enabledActions()
  return {
    action: { enum: [...legacyActions, ...enabled] },
    expectedUrl: { type: 'string' },
    selector: { type: 'string', description: 'Unique CSS or ref' },
    ref: { type: 'string', description: 'Element ref from inspect.' },
    x: { type: 'number', description: 'Viewport X.' },
    y: { type: 'number', description: 'Viewport Y.' },
    text: { type: 'string' },
    url: { type: 'string' },
    tabId: { type: 'string' },
    deltaY: { type: 'number', minimum: -2000, maximum: 2000 },
    key: {
      type: 'string',
      enum: ['Escape', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Space']
    },
    shift: { type: 'boolean' },
    filePath: { type: 'string', description: 'Workspace file' },
    ...(enabled.length ? extensionFields : {})
  }
}

const specific: Record<ExtendedAction, string[]> = {
  operationResult: [],
  mediaState: ['ref'],
  mediaPlay: ['ref'],
  mediaPause: ['ref'],
  mediaSeek: ['ref', 'seconds'],
  locate: ['role', 'name'],
  waitFor: ['role', 'name', 'condition'],
  selectOption: ['ref', 'option'],
  scrollElement: ['ref', 'deltaY'],
  drag: ['ref', 'destinationRef']
}
export function validatePreview(input: Record<string, unknown>): void {
  const action = input.action
  const props = previewSchema()
  if (typeof action !== 'string' || !props.action.enum.some((key) => key === action))
    throw Error('Invalid preview action')
  if (Object.keys(input).some((key) => !Object.hasOwn(props, key))) throw Error('Invalid preview arguments')
  if (!isExtension(action)) {
    if (Object.keys(extensionFields).some((key) => Object.hasOwn(input, key))) throw Error('Invalid preview arguments')
    for (const [key, value] of Object.entries(input)) {
      const type = ['x', 'y', 'deltaY'].includes(key) ? 'number' : key === 'shift' ? 'boolean' : 'string'
      if (typeof value !== type || (type === 'number' && !Number.isFinite(value)))
        throw Error('Invalid preview arguments')
    }
    return
  }
  const fields = ['action', 'expectedUrl', 'targetToken', 'operationId', ...specific[action]]
  if (action === 'waitFor' && input.defer !== undefined) fields.push('defer')
  const valid =
    fields.length === Object.keys(input).length &&
    fields.every((key) => {
      const value = input[key]
      if (key === 'defer') return typeof value === 'boolean'
      if (key === 'seconds') return typeof value === 'number' && Number.isFinite(value) && value >= 0
      if (key === 'deltaY')
        return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 2000 && value !== 0
      if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f]/.test(value)) return false
      if (key === 'operationId') return /^[\w.-]{1,80}$/.test(value)
      if (key === 'targetToken') return /^[a-f0-9-]{36}$/.test(value)
      if (key === 'ref' || key === 'destinationRef') return /^e[1-9]\d{0,2}$/.test(value)
      if (key === 'condition') return extensionFields.condition.enum.includes(value)
      if (key === 'expectedUrl') return value.length <= 4096
      if (key === 'role' && !/^[a-z][a-z0-9-]{0,63}$/.test(value)) return false
      return value.length <= (key === 'role' ? 64 : key === 'name' ? 120 : 200)
    })
  if (!valid)
    throw Error(
      'Invalid preview operation fields. Use expectedUrl, targetToken and operationId from the documented contract.'
    )
}
