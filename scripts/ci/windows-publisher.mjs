import { pathToFileURL } from 'node:url'
import { versionPlan } from './release-guard.mjs'

export function verifyPublisher(env, files) {
  if (!Array.isArray(files) || files.length !== 2) throw new Error('Expected installer and executable')
  // Only an owner-run protected release can use the default unsigned policy.
  const tag = 'refs/tags/v' + env.VERSION
  const unsignedWindows = env.GITHUB_REPOSITORY === 'propagno/oxespace' && env.GITHUB_ACTOR === 'propagno' &&
    env.GITHUB_TRIGGERING_ACTOR === 'propagno' && env.GITHUB_REF === tag && env.GITHUB_REF_PROTECTED === 'true' &&
    env.GITHUB_WORKFLOW_REF === 'propagno/oxespace/.github/workflows/release.yml@' + tag &&
    env.REQUIRED === 'false' && env.HAS_PIN === 'false' && env.EXPECTED === 'unconfigured' &&
    env.HAS_CERTIFICATE === 'false' && env.HAS_PASSWORD === 'false'
  if (unsignedWindows && files.every(f => f.status === 'NotSigned' && f.signer === '' && f.timestamp === false)) {
    versionPlan('v' + env.VERSION, env.PREVIOUS_STABLE)
    return 'unsigned'
  }
  if (!/^[a-f0-9]{40}$/i.test(env.EXPECTED ?? '') ||
      !files.every(f => f.status === 'Valid' && f.timestamp === true &&
        f.signer.toUpperCase() === env.EXPECTED.toUpperCase())) {
    throw new Error('Missing or invalid Authenticode publisher or timestamp')
  }
  return 'signed'
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (verifyPublisher(process.env, JSON.parse(process.env.SIGNATURES)) === 'unsigned') {
    console.log('::warning::Windows ' + process.env.VERSION + ' ships without Authenticode. Signed update index required.')
  }
}
