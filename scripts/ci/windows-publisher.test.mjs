import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifyPublisher } from './windows-publisher.mjs'

const env = {
  GITHUB_REPOSITORY: 'propagno/oxespace', GITHUB_REF: 'refs/tags/v1.6.33', VERSION: '1.6.33',
  REQUIRED: 'false', HAS_PIN: 'false', EXPECTED: 'unconfigured', PREVIOUS_STABLE: 'v1.6.32', HAS_CERTIFICATE: 'false', HAS_PASSWORD: 'false'
}
const unsigned = { status: 'NotSigned', signer: '', timestamp: false }
const valid = { status: 'Valid', signer: 'A'.repeat(40), timestamp: true }

test('optional signing applies only to protected owner releases with no signing configuration', () => {
  const files = [unsigned, unsigned]
  assert.throws(() => verifyPublisher(env, files))
  const release = { ...env, GITHUB_ACTOR: 'propagno', GITHUB_TRIGGERING_ACTOR: 'propagno', GITHUB_REF_PROTECTED: 'true',
    GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.33' }
  assert.equal(verifyPublisher(release, files), 'unsigned')
  for (const version of ['1.6.34-beta.0', '1.6.34-beta.1', '1.6.34', '1.7.0', '2.0.0']) {
    const ref = 'refs/tags/v' + version
    assert.equal(verifyPublisher({ ...release, VERSION: version, PREVIOUS_STABLE: 'v1.6.33',
      GITHUB_REF: ref, GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@' + ref }, files), 'unsigned')
  }
  for (const version of ['1.6.32', '1.6.31', '1.6.34-rc.1', '1.6.34/other', '1.6.34-beta.01']) {
    const ref = 'refs/tags/v' + version
    assert.throws(() => verifyPublisher({ ...release, VERSION: version, GITHUB_REF: ref,
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@' + ref }, files))
  }
  for (const change of [
    { GITHUB_ACTOR: 'other' }, { GITHUB_TRIGGERING_ACTOR: 'other' }, { GITHUB_REF_PROTECTED: 'false' },
    { GITHUB_WORKFLOW_REF: 'ci.yml' }, { GITHUB_REF: 'refs/heads/main' }, { PREVIOUS_STABLE: undefined },
    { GITHUB_REF: 'refs/tags/v1.6.34' }, { VERSION: '1.6.34' }, { GITHUB_REPOSITORY: 'fork/oxespace' },
    { REQUIRED: 'invalid' }, { REQUIRED: undefined }, { HAS_PIN: 'true' }, { HAS_PIN: undefined }, { EXPECTED: undefined },
    { REQUIRED: 'true' }, { EXPECTED: valid.signer }, { HAS_CERTIFICATE: 'true' },
    { HAS_PASSWORD: 'true' }, { HAS_PASSWORD: undefined }
  ]) assert.throws(() => verifyPublisher({ ...release, ...change }, files))
  for (const other of [valid, { ...unsigned, status: 'HashMismatch' }, { ...unsigned, status: 'UnknownError' },
    { ...unsigned, timestamp: true }, { ...unsigned, signer: valid.signer }]) {
    assert.throws(() => verifyPublisher(release, [unsigned, other]))
    assert.throws(() => verifyPublisher(release, [other, unsigned]))
  }
  assert.throws(() => verifyPublisher(release, [unsigned]))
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
