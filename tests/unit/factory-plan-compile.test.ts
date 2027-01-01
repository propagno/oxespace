import Ajv from 'ajv'
import { expect, test, vi } from 'vitest'
import { factoryPlan } from '../fixtures/factory'

test('Factory discovery leaves compilation to the first plan and reuses the strict validator', async () => {
  const compile = vi.spyOn(Ajv.prototype, 'compile')
  try {
    const { planSchema, validatePlan } = await import('../../electron/main/services/factory/policy')
    expect(planSchema).toBeDefined()
    expect(compile).not.toHaveBeenCalled()
    const supports = () => true
    expect(() => validatePlan({ ...factoryPlan, unexpected: true }, supports)).toThrow('INVALID_PLAN')
    expect(validatePlan(structuredClone(factoryPlan), supports).title).toBe(factoryPlan.title)
    expect(() => validatePlan(Object.create(factoryPlan), supports)).toThrow('INVALID_PLAN')
    expect(compile).toHaveBeenCalledExactlyOnceWith(planSchema)
  } finally {
    compile.mockRestore()
  }
})
