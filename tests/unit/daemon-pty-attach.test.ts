import { strict as assert } from 'node:assert'
import { setImmediate as proximoTurno } from 'node:timers/promises'
import { test } from 'vitest'
import { DaemonPtyClient } from '../../electron/main/services/terminal/daemon-pty'

test('uma limpeza tardia não inicia outro daemon depois de shutdown', async () => {
  let attempts = 0
  const client = new DaemonPtyClient({
    endpoint: '/teste.sock', platform: 'linux', token: '',
    reconnect: async () => { attempts++; throw new Error('unexpected reconnect') }
  })
  await assert.rejects(client.shutdown(), /not connected/)
  await assert.rejects(client.killSession('delayed'), /shutting down/)
  await assert.rejects(client.connect(), /shutting down/)
  assert.equal(attempts, 0)
})

function simularCliente() {
  const cliente = new DaemonPtyClient({ endpoint: '/teste.sock', platform: 'linux', token: '' })
  const transporte = cliente as unknown as {
    socket: { write: (linha: string) => boolean }
    onData: (trecho: string) => void
    proxies: Map<string, unknown>
  }
  transporte.socket = { write: () => true }
  const receber = (...linhas: unknown[]): void => {
    transporte.onData(linhas.map(linha => JSON.stringify(linha) + '\n').join(''))
  }
  return { cliente, receber, proxies: transporte.proxies }
}

function resposta(id: number, sessionId: string) {
  return {
    id, ok: true,
    result: {
      session: { sessionId, pid: 45, cols: 80, rows: 24, alive: true, cwd: '', startedAt: 1 },
      ringTail: 'início', snapshot: '', prologue: ''
    }
  }
}

test('a primeira leitura entrega replay, dados e saída ao consumidor após o await', async () => {
  const { cliente, receber, proxies } = simularCliente()
  const pedido = cliente.attachSession('a')
  receber(
    resposta(1, 'a'),
    { event: 'data', sessionId: 'a', data: 'ação🚀' },
    { event: 'data', sessionId: 'a', data: '\x1b[0m' },
    { event: 'exit', sessionId: 'a', exitCode: 7, signal: 2 },
    { event: 'data', sessionId: 'a', data: 'tardio' }
  )
  const { pty, ringTail } = await pedido
  const eventos: unknown[] = [ringTail]
  pty.onData(dado => eventos.push(dado))
  pty.onExit(saida => eventos.push(saida))
  await proximoTurno()
  assert.deepEqual(eventos, ['início', 'ação🚀', '\x1b[0m', { exitCode: 7, signal: 2 }])
  assert.equal(proxies.size, 0)
})

test('reanexar mantém o proxy original e a saída não o reinsere no mapa', async () => {
  const { cliente, receber, proxies } = simularCliente()
  const pedido = cliente.attachSession('a')
  receber(resposta(1, 'a'))
  const { pty } = await pedido
  const eventos: unknown[] = []
  pty.onData(dado => eventos.push(dado))
  pty.onExit(saida => eventos.push(saida))
  await proximoTurno()
  const novo = cliente.attachSession('a')
  const outro = cliente.attachSession('b')
  receber(
    resposta(3, 'b'),
    { event: 'data', sessionId: 'b', data: 'outro' },
    { event: 'data', sessionId: 'a', data: 'pendente' },
    resposta(2, 'a'),
    { event: 'exit', sessionId: 'a', exitCode: 0 }
  )
  assert.deepEqual(eventos, ['pendente', { exitCode: 0 }])
  assert.equal((await novo).pty, pty)
  const dados: string[] = []
  const b = await outro
  b.pty.onData(dado => dados.push(dado))
  await proximoTurno()
  assert.deepEqual(dados, ['outro'])
  assert.deepEqual([...proxies.keys()], ['b'])
})

test('falha de anexo não cria proxy nem impede a próxima resposta', async () => {
  const { cliente, receber, proxies } = simularCliente()
  const falha = cliente.attachSession('a')
  const lista = cliente.listSessions()
  receber({ id: 1, ok: false, error: 'ausente' }, { id: 2, ok: true, result: [] })
  await assert.rejects(falha, /ausente/)
  assert.deepEqual(await lista, [])
  assert.equal(proxies.size, 0)
})
