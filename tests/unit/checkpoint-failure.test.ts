import { expect, it } from 'vitest'
import { CheckpointLimitError, checkpointFailure } from '../../electron/main/services/conversation/checkpoint-failure'

it('classifies failed captures without leaking untrusted command output or paths', () => {
  expect(checkpointFailure(new CheckpointLimitError('file-count', 'private'))).toBe('file-count')
  expect(checkpointFailure(Object.assign(Error('private'), { code: 'SQLITE_FULL' }))).toBe('storage-full')
  expect(checkpointFailure(Object.assign(Error('private'), { code: 'EACCES' }))).toBe('access-denied')
  expect(checkpointFailure(Object.assign(Error('private'), { code: 128 }))).toBe('git-error')
  expect(checkpointFailure(Error('Checkpoint skipped: private'))).toBe('capture-error')
  expect(checkpointFailure({ reason: 'private' })).toBe('capture-error')
})
