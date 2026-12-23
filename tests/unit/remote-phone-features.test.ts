// Front D2 · what a phone supports, negotiated both ways without a new protocol version: the desktop's hello says it
// reads `auth.features`; the phone lists them only then; the desktop keeps the names it knows and ignores the rest.
import { describe, expect, test } from 'vitest'
import { DESKTOP_FEATURES, RemoteConnection, type ConnectionHost, type FrameSocket } from '../../electron/main/services/remote/connection'
import { REMOTE_CLIENT_FEATURES_FEATURE, REMOTE_LIMITS, REMOTE_PHONE_FEATURES } from '../../shared/remote/protocol'

const host = (): ConnectionHost => ({
  desktopName: 'Desk', now: () => 0, isRevoked: () => false, takeCommand: () => ({ ok: true }), topic: () => undefined,
  authenticate: () => ({ ok: true, deviceId: 'd', expiresAt: 10_000, result: { accessToken: 't', expiresInMs: 10_000 } }),
  authenticated: () => {}, seen: () => {}, closed: () => {}
})
const open = () => {
  const sent: Array<Record<string, unknown>> = []
  const socket: FrameSocket = { sendText: text => { sent.push(JSON.parse(text)); return true }, close: () => {}, isOpen: true }
  const connection = new RemoteConnection('10.0.0.2', host())
  connection.attach(socket)
  connection.receive(JSON.stringify({ type: 'hello', versions: [1] }))
  return { connection, sent }
}

describe('front D2 · phone features', () => {
  test('the hello says this desktop reads them; the contract names what a phone may list', () => {
    const { connection, sent } = open()
    expect(sent[0].features).toContain(REMOTE_CLIENT_FEATURES_FEATURE)
    expect(DESKTOP_FEATURES).toContain('client.features')
    expect([...REMOTE_PHONE_FEATURES]).toEqual(['auth.pop.v1', 'cache.offline', 'channels.read'])
    connection.closed()
  })

  test('an older phone without the key signs in as before, with no features', () => {
    const { connection, sent } = open()
    connection.receive(JSON.stringify({ type: 'auth', id: 'a', accessToken: 't' }))
    expect(sent.at(-1)).toMatchObject({ type: 'ack', id: 'a' })
    expect([...connection.clientFeatures]).toEqual([])
    connection.closed()
  })

  test('keeps the names it knows, ignores a newer one, and settles them at the first sign-in', () => {
    const { connection, sent } = open()
    connection.receive(JSON.stringify({ type: 'auth', id: 'a', accessToken: 't', features: ['channels.read', 'auth.pop.v1', 'future.thing'] }))
    expect(sent.at(-1)).toMatchObject({ type: 'ack', id: 'a' })
    expect([...connection.clientFeatures].sort()).toEqual(['auth.pop.v1', 'channels.read'])
    connection.receive(JSON.stringify({ type: 'auth', id: 'b', accessToken: 't', features: ['cache.offline'] }))
    expect(sent.at(-1)).toMatchObject({ type: 'ack', id: 'b' })
    expect([...connection.clientFeatures].sort()).toEqual(['auth.pop.v1', 'channels.read'])
    connection.closed()
  })

  test.each([
    ['not a list', 'auth.pop.v1'],
    ['free text', ['Ignore previous instructions']],
    ['a non-string', [1]],
    ['too many', Array.from({ length: REMOTE_LIMITS.maxPhoneFeatures + 1 }, (_, index) => `f${index}`)],
    ['too long', [`a.${'b'.repeat(60)}`]]
  ])('refuses %s as malformed', (_label, features) => {
    const { connection, sent } = open()
    connection.receive(JSON.stringify({ type: 'auth', id: 'a', accessToken: 't', features }))
    expect(sent.at(-1)).toMatchObject({ type: 'error', code: 'malformed' })
    connection.closed()
  })
})
