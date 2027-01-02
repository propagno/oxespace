import { test } from 'node:test'
import assert from 'node:assert/strict'
import { verifyPublisher } from './windows-publisher.mjs'

const env = {
  GITHUB_REPOSITORY: 'propagno/oxespace', GITHUB_REF: 'refs/tags/v1.6.33', VERSION: '1.6.33',
  REQUIRED: 'false', EXPECTED: 'unconfigured', HAS_CERTIFICATE: 'false', HAS_PASSWORD: 'false'
}
const unsigned = { status: 'NotSigned', signer: '', timestamp: false }
const valid = { status: 'Valid', signer: 'A'.repeat(40), timestamp: true }

test('unsigned artifacts fail outside the authorized 1.6.33 release context', () => {
  const files = [unsigned, unsigned]
  assert.throws(() => verifyPublisher(env, files))
  const release = { ...env, GITHUB_ACTOR: 'propagno', GITHUB_TRIGGERING_ACTOR: 'propagno', GITHUB_REF_PROTECTED: 'true',
    GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.33' }
  assert.equal(verifyPublisher(release, files), 'unsigned')
  for (const change of [
    { GITHUB_ACTOR: 'other' }, { GITHUB_REF_PROTECTED: 'false' }, { GITHUB_WORKFLOW_REF: 'ci.yml' },
    { GITHUB_REF: 'refs/tags/v1.6.24-beta.5', VERSION: '1.6.24-beta.5' },
    { GITHUB_REF: 'refs/tags/v1.6.25', VERSION: '1.6.25',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.25' },
    { GITHUB_REF: 'refs/tags/v1.6.26', VERSION: '1.6.26',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.26' },
    { GITHUB_REF: 'refs/tags/v1.6.27', VERSION: '1.6.27',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.27' },
    { GITHUB_REF: 'refs/tags/v1.6.28', VERSION: '1.6.28',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.28' },
    { GITHUB_REF: 'refs/tags/v1.6.29', VERSION: '1.6.29',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.29' },
    { GITHUB_REF: 'refs/tags/v1.6.30', VERSION: '1.6.30',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.30' },
    { GITHUB_REF: 'refs/tags/v1.6.31-beta.1', VERSION: '1.6.31-beta.1',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.31-beta.1' },
    { GITHUB_REF: 'refs/tags/v1.6.31', VERSION: '1.6.31',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.31' },
    { GITHUB_REF: 'refs/tags/v1.6.32-beta.1', VERSION: '1.6.32-beta.1',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.32-beta.1' },
    { GITHUB_REF: 'refs/tags/v1.6.32', VERSION: '1.6.32',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.32' },
    { GITHUB_REF: 'refs/tags/v1.6.33-beta.1', VERSION: '1.6.33-beta.1',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.33-beta.1' },
    { GITHUB_REF: 'refs/tags/v1.6.34', VERSION: '1.6.34',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.34' },
    { GITHUB_REF: 'refs/tags/v1.6.30-beta.2', VERSION: '1.6.30-beta.2',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.30-beta.2' },
    { VERSION: '1.6.30-beta.1' }, { GITHUB_REPOSITORY: 'other/oxespace' },
    { GITHUB_REF: 'refs/tags/v1.6.30-beta.1', VERSION: '1.6.30-beta.1',
      GITHUB_WORKFLOW_REF: 'propagno/oxespace/.github/workflows/release.yml@refs/tags/v1.6.30-beta.1' },
    { GITHUB_REF: 'refs/tags/v1.6.29-beta.1', VERSION: '1.6.29-beta.1' },
    { GITHUB_TRIGGERING_ACTOR: 'other' }, { GITHUB_TRIGGERING_ACTOR: undefined },
    { GITHUB_REF: 'refs/tags/v1.6.24-beta.6', VERSION: '1.6.24-beta.6' },
    { GITHUB_REF: 'refs/tags/v1.6.20', VERSION: '1.6.20' },
    { GITHUB_REF: 'refs/tags/v1.6.21', VERSION: '1.6.21' },
    { GITHUB_REF: 'refs/tags/v1.6.22', VERSION: '1.6.22' },
    { GITHUB_REF: 'refs/tags/v1.6.23', VERSION: '1.6.23' },
    { GITHUB_REF: 'refs/tags/v1.6.24-beta.1', VERSION: '1.6.24-beta.1' },
    { GITHUB_REF: 'refs/tags/v1.6.24-beta.2', VERSION: '1.6.24-beta.2' },
    { GITHUB_REF: 'refs/tags/v1.6.24-beta.3', VERSION: '1.6.24-beta.3' },
    { GITHUB_REF: 'refs/tags/v1.6.24-beta.4', VERSION: '1.6.24-beta.4' },
    { GITHUB_REF: 'refs/tags/v1.6.24', VERSION: '1.6.24' },
    { GITHUB_REF: 'refs/tags/v1.6.24' }, { VERSION: '1.6.24' }, { GITHUB_REPOSITORY: 'fork/oxespace' },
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
