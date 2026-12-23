import Ajv, { type ValidateFunction } from 'ajv'
import type { Route } from './capability-registry'
import { resultSchema } from './capability-registry'

// Only trusted, statically registered application contracts reach this compiler.
// No coercion, removal of unknown keys, defaults or external schema loading.
const ajv = new Ajv({ strict: true, allowUnionTypes: true, ownProperties: true, messages: true, addUsedSchema: false })
const compiled = new WeakMap<Route, ValidateFunction>()
const outputs = new WeakMap<object, ValidateFunction>()
export function validOutput(data: unknown, schema: object = resultSchema) {
  let validate = outputs.get(schema)
  if (!validate) {
    validate = ajv.compile(schema)
    outputs.set(schema, validate)
  }
  return validate(data)
}

export function compileInput(route: Route) {
  const existing = compiled.get(route)
  if (existing) return existing
  const validate = ajv.compile(route.input)
  compiled.set(route, validate)
  return validate
}

export function inputError(route: Route | undefined, input: unknown) {
  if (!route) return 'Unknown or missing action.'
  const validate = compileInput(route)
  if (validate(input)) return undefined
  const error = validate.errors?.[0]
  return (error?.instancePath || 'arguments') + ' ' + (error?.message ?? 'invalid')
}
