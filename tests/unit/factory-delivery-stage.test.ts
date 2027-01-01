import { expect, test } from 'vitest'
import { factoryFixtures } from '../fixtures/factory'
import { deliveryStage } from '../../src/components/Factory/labels'

test('distinguishes publication, PR, CI, review, queue and positive merge evidence', () => {
  const run = structuredClone(factoryFixtures.ciPending)
  const d = run.delivery!
  const stage = () => deliveryStage(run)
  expect(deliveryStage({ ...run, delivery: undefined, queue: { ...run.queue, reasonCode: 'PUSH_REQUIRED' } })).toBe('waiting_push')
  expect(deliveryStage({ ...run, delivery: { ...d, pr: undefined } })).toBe('waiting_pr')
  expect(stage()).toBe('CI_PENDING')
  d.checks = 'failed'
  expect(stage()).toBe('blocked')
  d.checks = 'passed'
  expect(stage()).toBe('waiting_review')
  d.review = 'approved'
  d.queued = true
  expect(stage()).toBe('merge_queue')
  d.queued = false
  expect(stage()).toBe('awaiting_merge')
  d.merge = 'unknown'
  expect(stage()).toBe('unknown')
  expect(deliveryStage({ ...run, state: 'merged' })).toBe('unknown')
  expect(deliveryStage(factoryFixtures.merged)).toBe('merged')
})
