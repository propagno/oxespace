import type { DaemonPtyClient } from '../../electron/main/services/terminal/daemon-pty'
import { NODE_EXECUTABLE } from './node-child'

export async function measureParallelEcho(client: DaemonPtyClient, cwd: string) {
  const probes: Array<(key: string) => Promise<number>> = []
  const listeners: Array<{ dispose(): void }> = []
  try {
    for (let i = 0; i < 8; i++) {
      const sessionId = 'parallel-' + i
      const code = `process.stdin.setRawMode(true);process.stdin.on('data',d=>console.log('ack'+${i}+d+'!'));console.log('ready')`
      await client.spawnSession({ sessionId, file: NODE_EXECUTABLE, args: ['-e', code], cwd, cols: 120, rows: 24 })
      const { pty, ringTail } = await client.attachSession(sessionId)
      let output = ringTail
      let check = (): void => {}
      listeners.push(pty.onData(chunk => { output += chunk; check() }))
      const wait = (marker: string) => new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(sessionId + ' missing ' + marker)), 5000)
        check = () => {
          if (!output.includes(marker)) return
          clearTimeout(timer)
          output = ''
          resolve(performance.now())
        }
        check()
      })
      await wait('ready')
      probes.push(async key => {
        const start = performance.now()
        const [end] = await Promise.all([wait('ack' + i + key + '!'), client.write(sessionId, key)])
        return end - start
      })
    }
    const times: number[] = []
    for (const key of 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ') {
      const round = await Promise.all(probes.map(probe => probe(key)))
      if (key !== 'a' && key !== 'b') times.push(...round)
    }
    times.sort((a, b) => a - b)
    return { n: times.length, p50ms: times[199], p95ms: times[379], maxMs: times[399] }
  } finally {
    for (const listener of listeners) listener.dispose()
  }
}
