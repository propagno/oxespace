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
  'drag', 'focus', 'doubleClick', 'check', 'uncheck', 'typeText', 'diagnostics'
] as const
export type ExtendedAction = (typeof mediaActions)[number] | (typeof interactionActions)[number]
export type PreviewAction = (typeof legacyActions)[number] | ExtendedAction
export interface ExtensionInput {
  expectedProfile?: import('../../../../shared/types/browser-preview').BrowserProfileSlot
  accountLabel?: string
  offset?: number
  expectRole?: string
  expectName?: string
  expectCondition?: 'visible' | 'hidden' | 'enabled'
  by?: 'role' | 'label' | 'text'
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
  ['operationResult', 'mediaState', 'locate', 'waitFor', 'diagnostics'].includes(action)
const extensionFields = {
  offset: {type:'integer',minimum:0,maximum:50000},
  by: { enum: ['role', 'label', 'text'] },
  expectRole: { type: 'string', maxLength: 64 },
  expectName: { type: 'string', maxLength: 120 },
  expectCondition: { enum: ['visible','hidden','enabled'] },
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
export const previewStatusNext = {
  loading: 'Wait for the Browser to finish opening the page, then check status again.',
  closed: 'Use oxespace_open_web_preview with the requested URL, then check status.',
  access_required: 'Ask the user to sign in with the intended account in Browser, then enable Agent access. Never ask for a token or password.',
  paused: 'The user has control. Wait until they resume automation, then inspect again.',
  covered: 'Wait for the current dialog to close, then check status.',
  ambiguous: 'Ask the user to select a single Browser window for this task.'
}

export function previewSchema() {
  const enabled = enabledActions()
  return {
    action: { enum: [...legacyActions, ...enabled] },
    expectedProfile: { enum: ['default','admin','reseller','customer'] },
    accountLabel: { type: 'string', minLength:1, maxLength:80 },
    expectedUrl: { type: 'string' },
    selector: { type: 'string' },
    ref: { type: 'string' },
    x: { type: 'number' },
    y: { type: 'number' },
    text: { type: 'string' },
    url: { type: 'string' },
    tabId: { type: 'string' },
    deltaY: { type: 'number', minimum: -2000, maximum: 2000 },
    key: {
      type: 'string',
      enum: ['Escape', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Backspace', 'Space']
    },
    shift: { type: 'boolean' },
    filePath: { type: 'string' },
    ...(enabled.length ? extensionFields : {})
  }
}

const specific: Record<ExtendedAction, string[]> = {
  focus: ['ref'], doubleClick: ['ref'], typeText: ['ref','text'], check: ['ref'], uncheck: ['ref'], diagnostics: [],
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
function supportsReceipt(action: string): boolean {
  return enabledActions().includes('waitFor') &&
    ['click', 'hover', 'fill', 'navigate', 'scroll', 'pressKey', 'uploadFile'].includes(action)
}

export function previewReceiptHint(action: unknown): string {
  if (typeof action !== 'string' || !supportsReceipt(action))
    return 'Omit targetToken, operationId and postconditions for this action.'
  return 'Use inspect. Copy the current url into expectedUrl, copy targetToken and provide a fresh operationId.' +
    (action === 'navigate' ? ' For navigate, url is the destination.' : '')
}

export function validatePreview(input: Record<string, unknown>): void {
  const action = input.action
  const props = previewSchema()
  if (typeof action !== 'string' || !props.action.enum.some((key) => key === action))
    throw Error('Invalid preview action')
  if (Object.keys(input).some((key) => !Object.hasOwn(props, key))) throw Error('Invalid preview arguments')
  if ('expectedProfile' in input || 'accountLabel' in input) {
    if (action !== 'inspect' || typeof input.expectedProfile !== 'string' ||
        !props.expectedProfile.enum.includes(input.expectedProfile) || typeof input.accountLabel !== 'string' ||
        !input.accountLabel.trim() || input.accountLabel.length > 80 || /[\u0000-\u001f]/.test(input.accountLabel))
      throw Error('Invalid preview account check')
  }
  const expectFields = ['expectRole','expectName','expectCondition']
  const post = expectFields.some(k => Object.hasOwn(input,k))
  if (post && (!enabledActions().includes('waitFor') || typeof input.expectRole !== 'string' ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(input.expectRole) || typeof input.expectName !== 'string' ||
    !input.expectName.trim() || input.expectName.length>120 || /[\u0000-\u001f]/.test(input.expectName) ||
    typeof input.expectCondition !== 'string' || !extensionFields.expectCondition.enum.includes(input.expectCondition)))
    throw Error('Invalid preview postcondition')
  if (!isExtension(action)) {
    if (action==='inspect' && input.offset!==undefined) {
      if(!Number.isSafeInteger(input.offset) || Number(input.offset)<0 || Number(input.offset)>50000) throw Error('Invalid preview offset')
      const rest={...input}
      delete rest.offset
      validatePreview(rest)
      return
    }
    if (post || input.operationId!==undefined || input.targetToken!==undefined) {
      if (!supportsReceipt(action) ||
        typeof input.targetToken!=='string' || !/^[a-f0-9-]{36}$/.test(input.targetToken) ||
        typeof input.operationId!=='string' || !/^[\w.-]{1,80}$/.test(input.operationId) ||
        typeof input.expectedUrl!=='string' || !input.expectedUrl || input.expectedUrl.length>4096) throw Error('Invalid preview receipt')
      const legacy = {...input}
      for(const key of ['targetToken','operationId',...expectFields]) delete legacy[key]
      validatePreview(legacy)
      return
    }
    if (Object.keys(extensionFields).some((key) => Object.hasOwn(input, key))) throw Error('Invalid preview arguments')
    for (const [key, value] of Object.entries(input)) {
      const type = ['x', 'y', 'deltaY'].includes(key) ? 'number' : key === 'shift' ? 'boolean' : 'string'
      if (typeof value !== type || (type === 'number' && !Number.isFinite(value)))
        throw Error('Invalid preview arguments')
    }
    return
  }
  const fields = ['action', 'expectedUrl', 'targetToken', 'operationId', ...specific[action]]
  if (post && !extensionRead(action)) fields.push(...expectFields)
  if (input.by!==undefined && (action==='waitFor'||action==='locate')) {
    if(typeof input.by!=='string'|| !extensionFields.by.enum.includes(input.by)) throw Error('Invalid locator')
    fields.push('by')
    if(input.by!=='role') fields.splice(fields.indexOf('role'),1)
  }
  if (action === 'waitFor' && input.defer !== undefined) fields.push('defer')
  const valid =
    fields.length === Object.keys(input).length &&
    fields.every((key) => {
      const value = input[key]
      if (key === 'text') return typeof value==='string' && value.length>0 && value.length<=128 && !/[\u0000-\u001f]/.test(value)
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
