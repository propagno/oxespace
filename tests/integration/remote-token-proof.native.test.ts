// Front D3 · auth.pop.v1: an access token signed in with a proof of the device key bound to this connection. Once a
// phone listed auth.pop.v1, a copied token without a valid proof is refused; an older phone signs in as before.
import { sign } from 'node:crypto'
import { afterEach, describe, expect, test } from 'vitest'
import { popSigningInput } from '../../shared/remote/protocol'
import { TestSocket, type Target } from '../helpers/remote-client'
import { Harness, newPhone, signRefresh, type Phone } from '../helpers/remote-gateway-harness'

const harnesses: Harness[] = []
afterEach(async () => { await Promise.all(harnesses.splice(0).map(value => value.close())) })

interface Paired { target: Target; phone: Phone; deviceId: string; accessToken: string }
async function paired(): Promise<Paired> {
  const h = new Harness()
  harnesses.push(h)
  const target = await h.enable()
  const { res, phone } = await h.pair()
  const body = res.body as { deviceId: string; accessToken: string }
  return { target, phone, deviceId: body.deviceId, accessToken: body.accessToken }
}
async function hello(target: Target): Promise<{ socket: TestSocket; challenge: string; features: string[] }> {
  const socket = await TestSocket.connect(target)
  const answer = await socket.ask({ type: 'hello', versions: [1] })
  return { socket, challenge: answer.challenge as string, features: answer.features as string[] }
}
const proof = (p: Paired, nonce: string, token = p.accessToken, phone = p.phone, fp = p.target.fp) =>
  sign('sha256', Buffer.from(popSigningInput(fp, p.deviceId, nonce, token)), phone.keys.privateKey).toString('base64url')
/** The phone's first sign-in after the desktop started: a refresh that lists auth.pop.v1. */
async function proveOnce(p: Paired): Promise<void> {
  const { socket, challenge } = await hello(p.target)
  const ack = await socket.ask({ type: 'auth', id: 'r', refresh: { deviceId: p.deviceId, nonce: challenge, signature: signRefresh(p.phone, p.target.fp, p.deviceId, challenge) }, features: ['auth.pop.v1'] })
  expect(ack).toMatchObject({ type: 'ack', id: 'r' })
  socket.close()
}

describe('front D3 · token proof of possession', () => {
  test('the desktop asks for it in its hello, and a token with a valid proof signs in', async () => {
    const p = await paired()
    const { socket, challenge, features } = await hello(p.target)
    expect(features).toContain('auth.pop.v1')
    expect(await socket.ask({ type: 'auth', id: 'a', accessToken: p.accessToken, proof: proof(p, challenge), features: ['auth.pop.v1'] })).toMatchObject({ type: 'ack', id: 'a' })
    socket.close()
  })

  test('an older phone, which never listed it, signs in with a bare token as before', async () => {
    const p = await paired()
    const { socket } = await hello(p.target)
    expect(await socket.ask({ type: 'auth', id: 'a', accessToken: p.accessToken })).toMatchObject({ type: 'ack', id: 'a' })
    socket.close()
  })

  test('after the phone listed it, a copied token without a proof, or with a wrong one, is refused', async () => {
    const p = await paired()
    await proveOnce(p)
    const bare = await hello(p.target)
    expect(await bare.socket.ask({ type: 'auth', id: 'a1', accessToken: p.accessToken })).toMatchObject({ type: 'error', code: 'unauthenticated' })
    bare.socket.close()
    // A proof made for another connection's challenge does not carry over.
    const first = await hello(p.target), second = await hello(p.target)
    expect(await second.socket.ask({ type: 'auth', id: 'a2', accessToken: p.accessToken, proof: proof(p, first.challenge) })).toMatchObject({ type: 'error', code: 'unauthenticated' })
    first.socket.close(); second.socket.close()
    const wrongKey = await hello(p.target)
    expect(await wrongKey.socket.ask({ type: 'auth', id: 'a3', accessToken: p.accessToken, proof: proof(p, wrongKey.challenge, p.accessToken, newPhone()) })).toMatchObject({ type: 'error', code: 'unauthenticated' })
    wrongKey.socket.close()
    const wrongFp = await hello(p.target)
    expect(await wrongFp.socket.ask({ type: 'auth', id: 'a4', accessToken: p.accessToken, proof: proof(p, wrongFp.challenge, p.accessToken, p.phone, 'cd'.repeat(32)) })).toMatchObject({ type: 'error', code: 'unauthenticated' })
    wrongFp.socket.close()
    const good = await hello(p.target)
    expect(await good.socket.ask({ type: 'auth', id: 'a5', accessToken: p.accessToken, proof: proof(p, good.challenge) })).toMatchObject({ type: 'ack', id: 'a5' })
    good.socket.close()
  })

  test('a proof is checked whenever it is sent, and only goes with a token', async () => {
    const p = await paired()
    const bad = await hello(p.target)
    expect(await bad.socket.ask({ type: 'auth', id: 'b1', accessToken: p.accessToken, proof: proof(p, bad.challenge, p.accessToken, newPhone()) })).toMatchObject({ type: 'error', code: 'unauthenticated' })
    bad.socket.close()
    const withRefresh = await hello(p.target)
    const refresh = { deviceId: p.deviceId, nonce: withRefresh.challenge, signature: signRefresh(p.phone, p.target.fp, p.deviceId, withRefresh.challenge) }
    expect(await withRefresh.socket.ask({ type: 'auth', id: 'b2', refresh, proof: 'abc' })).toMatchObject({ type: 'error', code: 'malformed' })
    withRefresh.socket.close()
  })
})
