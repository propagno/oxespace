import { connect } from 'node:net'

export function sendRawAndWaitForClose(endpoint: string, payload: string): Promise<{ received: string; closed: boolean }> {
  return new Promise((resolve, reject) => {
    const socket = connect(endpoint)
    let received = ''
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        socket.destroy()
        resolve({ received, closed: false })
      }
    }, 1500)
    socket.on('connect', () => { socket.write(`${payload}\n`) })
    socket.on('data', chunk => { received += chunk.toString('utf8') })
    socket.on('close', () => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolve({ received, closed: true })
      }
    })
    socket.on('error', err => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        reject(err)
      }
    })
  })
}
