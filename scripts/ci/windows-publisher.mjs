import { pathToFileURL } from 'node:url'

export function verifyPublisher(env, files) {
  if (!Array.isArray(files) || files.length !== 2) throw new Error('Expected installer and executable')
  const temporary = env.GITHUB_REPOSITORY === 'propagno/oxespace' &&
    env.GITHUB_REF === 'refs/tags/v1.6.24-beta.3' && env.VERSION === '1.6.24-beta.3' &&
    env.REQUIRED === 'false' && env.EXPECTED === 'unconfigured' &&
    env.HAS_CERTIFICATE === 'false' && env.HAS_PASSWORD === 'false'
  if (temporary) {
    if (files.every(f => f.status === 'NotSigned' && f.signer === '' && f.timestamp === false)) {
      return 'unsigned'
    }
    throw new Error('Only two explicitly unsigned binaries qualify for the 1.6.24-beta.3 exception')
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
    console.log('::warning::Windows 1.6.24-beta.3 ships without Authenticode. Signed update index required.')
  }
}
