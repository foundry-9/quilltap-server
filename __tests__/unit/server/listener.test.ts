/**
 * The parts of the server's listener (`server/listener.ts`), each on a bare
 * `http.Server` at a port of its own on 127.0.0.1: the timeouts, taking the
 * port, an upgrade that is refused, and the drain.
 */

import { createServer, request, type Server } from 'node:http'
import { connect, type AddressInfo } from 'node:net'

import { WebSocket, WebSocketServer } from 'ws'

import { resolveListeningPort } from '@/lib/net/listening-port'
import { handleRealtimeUpgrade } from '@/lib/realtime/ws'
import { createDevProxyUpgrade } from '@/server/http/dev-proxy'
import {
  createHttpServer,
  dispatchUpgrade,
  drainListener,
  ListenError,
  openListener,
  provePortFree,
  RelayedSockets,
} from '@/server/listener'

const HOST = '127.0.0.1'
const portOf = (server: Server): number => (server.address() as AddressInfo).port

const open: Server[] = []

/** A listening server, closed after the test. */
async function listening(server: Server): Promise<Server> {
  await new Promise<void>((resolve) => server.listen(0, HOST, resolve))
  open.push(server)
  return server
}

function statusOf(port: number): Promise<number | undefined> {
  return new Promise((resolve, reject) => {
    const req = request({ host: HOST, port, agent: false }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
}

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})

afterEach(async () => {
  jest.restoreAllMocks()
  for (const server of open.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

describe('createHttpServer', () => {
  it('sets no limit on how long a body may take, and leaves the other two timeouts as Node sets them', () => {
    const server = createHttpServer(() => undefined)
    const plain = createServer()

    expect(plain.requestTimeout).toBeGreaterThan(0)
    expect(server.requestTimeout).toBe(0)
    expect(server.headersTimeout).toBe(plain.headersTimeout)
    expect(server.headersTimeout).toBeGreaterThan(0)
    expect(server.keepAliveTimeout).toBe(plain.keepAliveTimeout)
  })
})

describe('taking the port', () => {
  it('proves a free port free and leaves it free', async () => {
    const first = await listening(createServer())
    const port = portOf(first)
    open.splice(0)
    await new Promise((resolve) => first.close(resolve))

    await provePortFree({ port, hostname: HOST })
    const server = createServer()
    await openListener(server, { port, hostname: HOST })
    open.push(server)

    expect(portOf(server)).toBe(port)
  })

  it.each(['provePortFree', 'openListener'] as const)('%s names the port that is in use, in one line', async (how) => {
    const port = portOf(await listening(createServer()))
    const address = { port, hostname: HOST }
    const attempt = how === 'provePortFree' ? provePortFree(address) : openListener(createServer(), address)

    const error = await attempt.then(() => null, (e: unknown) => e)

    expect(error).toBeInstanceOf(ListenError)
    expect((error as ListenError).code).toBe('EADDRINUSE')
    expect((error as ListenError).message).toContain(`port ${port} on ${HOST} is already in use`)
    expect((error as ListenError).message).not.toContain('\n')
  })

  it('says what PORT was set to when it is not a port number', async () => {
    const attempt = provePortFree({ port: Number('abc'), hostname: HOST, portSetting: 'abc' })

    await expect(attempt).rejects.toThrow('PORT is set to "abc", which is not a port number')
  })

  it.each(['0', 'banana', '70000'])('refuses PORT=%s before start-up, as server/main.ts reads it', async (portSetting) => {
    const port = resolveListeningPort(portSetting) ?? Number.NaN

    await expect(provePortFree({ port, hostname: HOST, portSetting })).rejects.toThrow(
      `PORT is set to "${portSetting}", which is not a port number. Use a number from 1 to 65535.`,
    )
  })
})

describe('a refused upgrade', () => {
  it('keeps serving after an error on the refused socket', async () => {
    const wss = new WebSocketServer({ noServer: true })
    const server = await listening(createServer((_req, res) => res.end('ok')))
    server.on('upgrade', (req, socket, head) =>
      dispatchUpgrade(wss, 'Realtime', req, socket, head, async () => handleRealtimeUpgrade))

    // The real handler turns this one away: its Host is not one it knows.
    const answer = await new Promise<string>((resolve, reject) => {
      const client = connect(portOf(server), HOST)
      let received = ''
      client.on('error', reject)
      client.on('data', (data) => {
        received += data.toString('latin1')
        if (received.includes('\r\n\r\n')) client.write(Buffer.from([0xff, 0x00]))
      })
      client.on('close', () => resolve(received))
      client.write([
        'GET /api/v1/system/realtime/stream HTTP/1.1', 'Host: elsewhere.example', 'Connection: Upgrade', 'Upgrade: websocket',
        'Sec-WebSocket-Version: 13', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', '', '',
      ].join('\r\n'))
    })

    expect(answer).toContain('101 Switching Protocols')
    expect(await statusOf(portOf(server))).toBe(200)
    wss.close()
  })
})

describe('drainListener', () => {
  it('does not wait for a page\'s reload socket, which is relayed and stays open', async () => {
    const ng = await listening(createServer())
    const ngSockets = new WebSocketServer({ server: ng })
    const relayed = new RelayedSockets()
    const server = createHttpServer(() => undefined)
    await new Promise<void>((resolve) => server.listen(0, HOST, resolve))
    const upgrade = createDevProxyUpgrade(new URL(`http://${HOST}:${portOf(ng)}`))
    server.on('upgrade', (req, socket, head) => {
      relayed.add(socket)
      upgrade(req, socket, head)
    })
    const page = new WebSocket(`ws://${HOST}:${portOf(server)}/`, { origin: `http://${HOST}:${portOf(server)}` })
    await new Promise<void>((resolve, reject) => {
      page.on('open', () => resolve())
      page.on('error', reject)
    })
    const pageClosed = new Promise<void>((resolve) => page.on('close', () => resolve()))

    let drained = false
    const drain = drainListener(server, new WebSocketServer({ noServer: true }), relayed).then(() => { drained = true })
    // Were the reload socket left open, neither of these would settle until
    // the dev server went.
    let timer: NodeJS.Timeout | undefined
    await Promise.race([Promise.all([drain, pageClosed]), new Promise((resolve) => { timer = setTimeout(resolve, 3_000) })])
    clearTimeout(timer)

    expect(drained).toBe(true)
    for (const client of ngSockets.clients) client.terminate()
    ngSockets.close()
  })

  it('resolves for a server that never listened', async () => {
    await expect(drainListener(createServer(), new WebSocketServer({ noServer: true }), new RelayedSockets())).resolves.toBeUndefined()
  })
})
