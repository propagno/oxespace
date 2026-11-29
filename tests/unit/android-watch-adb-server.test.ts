// @vitest-environment node
/**
 * OXE-500: the device watch never starts the adb server. It runs from the app's start; `adb devices` with no server
 * forks one, a daemon that outlived the app holding every handle it inherited from it. On CI that was the test's
 * sockets to the app: the first launch of each runner could not be closed for 15 s (the heavy-user probe's "quit with
 * 18 live shells (first run)"). A fake adb and a fake server check; the probe itself is checked on loopback sockets.
 */
import { createServer, type Server } from 'node:net'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { adbServerListening, AndroidDevices, type AdbResult, type AdbRunner } from '../../electron/main/services/android/android-devices'

const ok = (stdout = ''): AdbResult => ({ status: 0, stdout, stderr: '' })

function fakeAdb(devices: Record<string, string>) {
  const calls: string[] = []
  const run: AdbRunner = async args => {
    const line = args.join(' ')
    calls.push(line)
    if (line === 'devices -l') return ok(['List of devices attached', ...Object.entries(devices).map(([serial, state]) => `${serial}          ${state} model:Pixel_8`)].join('\n') + '\n')
    if (line.endsWith('shell getprop ro.build.version.sdk')) return ok('36\n')
    return { status: 1, stdout: '', stderr: `unexpected ${line}` }
  }
  return { run, calls, devices }
}

const servers: Server[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(servers.splice(0).map(server => new Promise(resolve => server.close(resolve))))
})

async function listening(): Promise<number> {
  const server = createServer(socket => socket.destroy())
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as { port: number }).port
}

describe('OXE-500 · the device watch and the adb server', () => {
  test('a vigia de dispositivos não inicia o servidor do adb', async () => {
    vi.useFakeTimers()
    const adb = fakeAdb({ 'emulator-5554': 'device' })
    const devices = new AndroidDevices({ run: adb.run, serverListening: async () => false })
    const left: string[] = []
    const stop = devices.watchDevices({ onDisconnected: serial => { left.push(serial) } })
    await vi.advanceTimersByTimeAsync(10_000)
    stop()
    expect(adb.calls, 'adb is never run while no server listens').toEqual([])
    expect(left).toEqual([])
  })

  test('com o servidor do adb já no ar, a vigia lista e informa o aparelho que saiu', async () => {
    vi.useFakeTimers()
    const adb = fakeAdb({ 'emulator-5554': 'device', R58N12345: 'device' })
    let up = true
    const devices = new AndroidDevices({ run: adb.run, serverListening: async () => up })
    const left: string[] = []
    const stop = devices.watchDevices({ onDisconnected: serial => { left.push(serial) } })
    await vi.advanceTimersByTimeAsync(2_500)
    delete adb.devices['emulator-5554']
    await vi.advanceTimersByTimeAsync(2_500)
    expect(left).toEqual(['emulator-5554'])
    // The server goes away (adb kill-server elsewhere): the device it listed is gone too, and adb is not run again.
    up = false
    const before = adb.calls.length
    await vi.advanceTimersByTimeAsync(5_000)
    stop()
    expect(left).toEqual(['emulator-5554', 'R58N12345'])
    expect(adb.calls.length).toBe(before)
  })

  test('the probe says yes only when something listens on the adb port, and never sends anything', async () => {
    const port = await listening()
    expect(await adbServerListening({ ANDROID_ADB_SERVER_PORT: String(port) })).toBe(true)
    await new Promise(resolve => servers.pop()!.close(resolve))
    expect(await adbServerListening({ ANDROID_ADB_SERVER_PORT: String(port) })).toBe(false)
    // A server elsewhere (ADB_SERVER_SOCKET) is not probed here: adb is asked, as before.
    expect(await adbServerListening({ ADB_SERVER_SOCKET: 'tcp:10.0.2.2:5037', ANDROID_ADB_SERVER_PORT: String(port) })).toBe(true)
  })

  test('a fake adb injected by a test keeps the watch as it was', async () => {
    vi.useFakeTimers()
    const adb = fakeAdb({ R58N12345: 'device' })
    const devices = new AndroidDevices({ run: adb.run })
    const stop = devices.watchDevices({ onDisconnected: () => undefined })
    await vi.advanceTimersByTimeAsync(0)
    stop()
    expect(adb.calls).toContain('devices -l')
  })
})
