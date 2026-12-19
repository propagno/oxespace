import { pathToFileURL } from 'node:url'

export function verifyPublisher(env, files) {
  if (!Array.isArray(files) || files.length !== 2) throw new Error('Expected installer and executable')
  // One owner-approved desktop prerelease. Any signing configuration closes the exception.
  const tag = 'refs/tags/v1.6.24-beta.5'
  const unsignedBeta = env.GITHUB_REPOSITORY === 'propagno/oxespace' && env.GITHUB_ACTOR === 'propagno' &&
    env.GITHUB_REF === tag && env.VERSION === '1.6.24-beta.5' && env.GITHUB_REF_PROTECTED === 'true' &&
    env.GITHUB_WORKFLOW_REF === 'propagno/oxespace/.github/workflows/release.yml@' + tag &&
    env.REQUIRED === 'false' && env.EXPECTED === 'unconfigured' &&
    env.HAS_CERTIFICATE === 'false' && env.HAS_PASSWORD === 'false'
  if (unsignedBeta && files.every(f => f.status === 'NotSigned' && f.signer === '' && f.timestamp === false)) {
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
    console.log('::warning::Windows 1.6.24-beta.5 ships without Authenticode. Signed update index required.')
  }
}
