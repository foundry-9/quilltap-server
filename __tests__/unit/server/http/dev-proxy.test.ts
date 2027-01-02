/**
 * The Angular dev server behind the Node server (server/http/dev-proxy.ts;
 * 5.0 port, spec 2 §5.2): page requests are sent on to `ng serve` and come
 * back with the Angular policy, and the reload socket is connected only after
 * the origin gate has passed it.
 */

import { spawnSync } from 'node:child_process'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'

import { WebSocket, WebSocketServer } from 'ws'

import { createDevProxyHandler, createDevProxyUpgrade } from '@/server/http/dev-proxy'
import { PAGE_CONTENT_SECURITY_POLICY } from '@/server/http/security-headers'
import { defaultNgDevUrl, resolveNgDevUrl } from '@/server/ng-dev-url'

const TARGET = new URL('http://127.0.0.1:4200')

describe('resolveNgDevUrl', () => {
  it('defaults to the dev server on loopback', () => {
    expect(resolveNgDevUrl({}).href).toBe('http://127.0.0.1:4200/')
    expect(resolveNgDevUrl({ QUILLTAP_NG_DEV_URL: '  ', PORT: '' }).href).toBe('http://127.0.0.1:4200/')
  })

  it.each([
    ['3000', 4200],
    ['3005', 4205],
    ['3006', 4206],
    ['65000', 63800],
    ['0', 4200],
    ['nonsense', 4200],
  ])("gives a server on port %s its own, %i", (port, expected) => {
    expect(defaultNgDevUrl(port)).toBe(`http://127.0.0.1:${expected}`)
    expect(resolveNgDevUrl({ PORT: port }).port).toBe(String(expected))
  })

  it('takes another address', () => {
    expect(resolveNgDevUrl({ QUILLTAP_NG_DEV_URL: 'http://localhost:4300', PORT: '3005' }).origin).toBe('http://localhost:4300')
  })

  it('refuses what is not an http(s) URL', () => {
    expect(() => resolveNgDevUrl({ QUILLTAP_NG_DEV_URL: 'not a url' })).toThrow('QUILLTAP_NG_DEV_URL is not a URL')
    expect(() => resolveNgDevUrl({ QUILLTAP_NG_DEV_URL: 'file:///etc/passwd' })).toThrow('must be an http: or https: URL')
  })
})

describe('createDevProxyHandler', () => {
  function proxyWith(answer: Response | Error, ownPid?: number, problem?: string) {
    const calls: { url: string; init: RequestInit }[] = []
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), init: init ?? {} })
      if (answer instanceof Error) throw answer
      return answer
    }) as typeof fetch
    return { handle: createDevProxyHandler(TARGET, { ownPid, problem, fetchImpl }), calls }
  }

  it('asks the dev server for the same path and query, as itself', async () => {
    const { handle, calls } = proxyWith(new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }))
    await handle(
      new Request('http://quilltap.example:3000/workspace/deep?open=home', {
        headers: { Host: 'quilltap.example:3000', 'Accept-Encoding': 'gzip, br', Accept: 'text/html', Connection: 'keep-alive' },
      }),
    )
    expect(calls).toHaveLength(1)
    expect(calls[0].url).toBe('http://127.0.0.1:4200/workspace/deep?open=home')
    const sent = new Headers(calls[0].init.headers)
    expect(sent.get('host')).toBeNull()
    expect(sent.get('connection')).toBeNull()
    expect(sent.get('accept-encoding')).toBe('identity')
    expect(sent.get('accept')).toBe('text/html')
    expect(calls[0].init.method).toBe('GET')
    expect(calls[0].init.redirect).toBe('manual')
  })

  it('answers with the dev server\'s status, type and body, under the page policy', async () => {
    const { handle } = proxyWith(
      new Response('export const a = 1', {
        status: 200,
        headers: {
          'Content-Type': 'text/javascript',
          'Cache-Control': 'no-cache',
          'Content-Encoding': 'gzip',
          'Content-Length': '999',
          'Content-Security-Policy': "default-src 'none'",
        },
      }),
    )
    const res = await handle(new Request('http://localhost:3000/main.js'))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/javascript')
    expect(res.headers.get('cache-control')).toBe('no-cache')
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(res.headers.get('content-length')).toBeNull()
    expect(res.headers.get('content-security-policy')).toBe(PAGE_CONTENT_SECURITY_POLICY)
    expect(await res.text()).toBe('export const a = 1')
  })

  it('passes a 404 through', async () => {
    const { handle } = proxyWith(new Response('nope', { status: 404 }))
    expect((await handle(new Request('http://localhost:3000/missing.js'))).status).toBe(404)
  })

  it('answers 502, saying how to start the dev server, when it is not running', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { handle } = proxyWith(new TypeError('fetch failed'))
    const res = await handle(new Request('http://localhost:3000/'))
    expect(res.status).toBe(502)
    const text = await res.text()
    expect(text).toContain('http://127.0.0.1:4200')
    expect(text).toContain('npm run dev:web')
    jest.restoreAllMocks()
  })

  it('says the app is being built, and tries again, while the dev server npm run dev started is running', async () => {
    const { handle } = proxyWith(new TypeError('fetch failed'), process.pid)
    const res = await handle(new Request('http://localhost:3000/'))
    expect(res.status).toBe(503)
    expect(res.headers.get('refresh')).toBe('2')
    const text = await res.text()
    expect(text).toContain('is being built')
    expect(text).not.toContain('dev:web')
  })

  it('says why npm run dev could not start one', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { handle } = proxyWith(new TypeError('fetch failed'), undefined, 'This Node is too old.')
    const res = await handle(new Request('http://localhost:3000/'))
    expect(res.status).toBe(502)
    const text = await res.text()
    expect(text).toContain('This Node is too old.')
    expect(text).not.toContain('dev:web')
    jest.restoreAllMocks()
  })

  it('says the dev server has stopped, and does not try again, once that process is gone', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { pid } = spawnSync(process.execPath, ['-e', ''])
    const { handle } = proxyWith(new TypeError('fetch failed'), pid)
    const res = await handle(new Request('http://localhost:3000/'))
    expect(res.status).toBe(502)
    expect(res.headers.get('refresh')).toBeNull()
    expect(await res.text()).toContain('has stopped')
    jest.restoreAllMocks()
  })
})

describe('createDevProxyUpgrade', () => {
  let upstream: Server
  let upstreamSockets: WebSocketServer
  let front: Server
  let frontPort: number
  const upstreamHosts: (string | undefined)[] = []

  const listen = (server: Server) =>
    new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)))

  beforeAll(async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    upstream = createServer()
    upstreamSockets = new WebSocketServer({ server: upstream })
    upstreamSockets.on('connection', (ws, req) => {
      upstreamHosts.push(req.headers.host)
      ws.send(`connected ${req.url}`)
      ws.on('message', (data) => ws.send(`echo ${String(data)}`))
    })
    const upstreamPort = await listen(upstream)

    const upgrade = createDevProxyUpgrade(new URL(`http://127.0.0.1:${upstreamPort}`))
    front = createServer()
    front.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => upgrade(req, socket, head))
    frontPort = await listen(front)
  })

  afterAll(async () => {
    jest.restoreAllMocks()
    for (const client of upstreamSockets.clients) client.terminate()
    upstreamSockets.close()
    await new Promise((resolve) => upstream.close(resolve))
    await new Promise((resolve) => front.close(resolve))
  })

  it('connects the reload socket to the dev server, both ways, as the dev server\'s own host', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${frontPort}/?token=abc`, { origin: `http://127.0.0.1:${frontPort}` })
    const messages: string[] = []
    await new Promise<void>((resolve, reject) => {
      ws.on('error', reject)
      ws.on('message', (data) => {
        messages.push(String(data))
        if (messages.length === 1) ws.send('ping')
        if (messages.length === 2) resolve()
      })
    })
    ws.close()
    expect(messages).toEqual(['connected /?token=abc', 'echo ping'])
    expect(upstreamHosts.at(-1)).toBe(`127.0.0.1:${(upstream.address() as AddressInfo).port}`)
  })

  it('refuses a socket opened by a page on another origin', async () => {
    const before = upstreamHosts.length
    const ws = new WebSocket(`ws://127.0.0.1:${frontPort}/`, { origin: 'https://evil.example' })
    const status = await new Promise<number | string>((resolve) => {
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
      ws.on('open', () => resolve('opened'))
      ws.on('error', () => resolve('error'))
    })
    ws.terminate()
    expect(status).toBe(403)
    expect(upstreamHosts).toHaveLength(before)
  })

  it.each(['evil.example', '192.168.1.20:3000'])('refuses a socket addressed to a host this server does not answer to: %s', async (host) => {
    const saved = process.env.QUILLTAP_HOST
    process.env.QUILLTAP_HOST = '127.0.0.1'
    try {
      const ws = new WebSocket(`ws://127.0.0.1:${frontPort}/`, { headers: { Host: host } })
      const status = await new Promise<number | string>((resolve) => {
        ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
        ws.on('open', () => resolve('opened'))
        ws.on('error', () => resolve('error'))
      })
      ws.terminate()
      expect(status).toBe(403)
    } finally {
      if (saved === undefined) delete process.env.QUILLTAP_HOST
      else process.env.QUILLTAP_HOST = saved
    }
  })

  it('answers 502 when the dev server is not there', async () => {
    const dead = createServer()
    const deadPort = await listen(dead)
    await new Promise((resolve) => dead.close(resolve))
    const upgrade = createDevProxyUpgrade(new URL(`http://127.0.0.1:${deadPort}`))
    const lone = createServer()
    lone.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => upgrade(req, socket, head))
    const port = await listen(lone)
    const ws = new WebSocket(`ws://127.0.0.1:${port}/`)
    const status = await new Promise<number | string>((resolve) => {
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
      ws.on('open', () => resolve('opened'))
      ws.on('error', () => resolve('error'))
    })
    ws.terminate()
    await new Promise((resolve) => lone.close(resolve))
    expect(status).toBe(502)
  })
})
