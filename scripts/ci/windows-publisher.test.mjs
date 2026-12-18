import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifyPublisher } from './windows-publisher.mjs'

const env = {
  GITHUB_REPOSITORY: 'propagno/oxespace', GITHUB_REF: 'refs/tags/v1.6.24-beta.4', VERSION: '1.6.24-beta.4',
  REQUIRED: 'false', EXPECTED: 'unconfigured', HAS_CERTIFICATE: 'false', HAS_PASSWORD: 'false'
}
const unsigned = { status: 'NotSigned', signer: '', timestamp: false }
const valid = { status: 'Valid', signer: 'A'.repeat(40), timestamp: true }

test('exception is limited to 1.6.24-beta.4 without any signing configuration', () => {
  const files = [unsigned, unsigned]
  assert.equal(verifyPublisher(env, files), 'unsigned')
  for (const change of [
    { GITHUB_REF: 'refs/tags/v1.6.20', VERSION: '1.6.20' },
    { GITHUB_REF: 'refs/tags/v1.6.21', VERSION: '1.6.21' },
    { GITHUB_REF: 'refs/tags/v1.6.22', VERSION: '1.6.22' },
    { GITHUB_REF: 'refs/tags/v1.6.23', VERSION: '1.6.23' },
    { GITHUB_REF: 'refs/tags/v1.6.24-beta.1', VERSION: '1.6.24-beta.1' },
    { GITHUB_REF: 'refs/tags/v1.6.24-beta.2', VERSION: '1.6.24-beta.2' },
    { GITHUB_REF: 'refs/tags/v1.6.24-beta.3', VERSION: '1.6.24-beta.3' },
    { GITHUB_REF: 'refs/tags/v1.6.24-beta.5', VERSION: '1.6.24-beta.5' },
    { GITHUB_REF: 'refs/tags/v1.6.24', VERSION: '1.6.24' },
    { GITHUB_REF: 'refs/tags/v1.6.24' }, { VERSION: '1.6.24' }, { GITHUB_REPOSITORY: 'fork/oxespace' },
    { REQUIRED: 'true' }, { EXPECTED: valid.signer }, { HAS_CERTIFICATE: 'true' },
    { HAS_PASSWORD: 'true' }, { HAS_PASSWORD: undefined }
  ]) assert.throws(() => verifyPublisher({ ...env, ...change }, files))
  for (const other of [valid, { ...unsigned, status: 'HashMismatch' }, { ...unsigned, status: 'UnknownError' },
    { ...unsigned, timestamp: true }, { ...unsigned, signer: valid.signer }]) {
    assert.throws(() => verifyPublisher(env, [unsigned, other]))
  }
  assert.throws(() => verifyPublisher(env, [unsigned]))
})

test('both binaries require the pinned publisher and a timestamp after approval', () => {
  const approved = { ...env, REQUIRED: 'true', EXPECTED: valid.signer.toLowerCase() }
  assert.equal(verifyPublisher(approved, [valid, valid]), 'signed')
  for (const other of [unsigned, { ...valid, signer: 'B'.repeat(40) },
    { ...valid, timestamp: false }, { ...valid, status: 'NotTrusted' }]) {
    assert.throws(() => verifyPublisher(approved, [other, valid]))
    assert.throws(() => verifyPublisher(approved, [valid, other]))
  }
})
