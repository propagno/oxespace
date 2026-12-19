import { pathToFileURL } from 'node:url'

export function verifyPublisher(env, files) {
  if (!Array.isArray(files) || files.length !== 2) throw new Error('Expected installer and executable')
  if (!/^[a-f0-9]{40}$/i.test(env.EXPECTED ?? '') ||
      !files.every(f => f.status === 'Valid' && f.timestamp === true &&
        f.signer.toUpperCase() === env.EXPECTED.toUpperCase())) {
    throw new Error('Missing or invalid Authenticode publisher or timestamp')
  }
  return 'signed'
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verifyPublisher(process.env, JSON.parse(process.env.SIGNATURES))
}
