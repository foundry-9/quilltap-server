/**
 * The Node bridge (server/http/node-bridge.ts) against a real listener on an
 * ephemeral port, one case per behaviour the server needs from it
 * (docs/developer/features/v5-0-server.md §5.4, items 1–8).
 *
 * Each case serves its own handler from one `http.Server` on 127.0.0.1 and
 * talks to it with Node's `http` client or a raw socket, so what is checked is
 * what goes over the wire. The listener is closed after the suite.
 */

import http from 'node:http'
import net from 'node:net'
import { Readable } from 'node:stream'

import { createNodeRequestListener, type FetchHandler } from '@/server/http/node-bridge'

const ORIGINAL_REQUEST = globalThis.Request
const ORIGINAL_RESPONSE = globalThis.Response

let handler: FetchHandler = async () => new Response('unset')
let server: http.Server
let port: number

beforeAll(async () => {
  server = http.createServer(createNodeRequestListener((request, node) => handler(request, node)))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as net.AddressInfo).port
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'info').mockImplementation(() => undefined)
})

afterEach(() => {
  jest.restoreAllMocks()
})

interface Deferred<T = void> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

function request(
  path: string,
  options: http.RequestOptions = {},
): { req: http.ClientRequest; response: Promise<http.IncomingMessage> } {
  const req = http.request({ host: '127.0.0.1', port, path, agent: false, ...options })
  const response = new Promise<http.IncomingMessage>((resolve, reject) => {
    req.on('response', resolve)
    req.on('error', reject)
  })
  return { req, response }
}

function readAll(res: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    res.on('data', (c: Buffer) => chunks.push(c))
    res.on('end', () => resolve(Buffer.concat(chunks)))
    res.on('error', reject)
  })
}

/** Everything the server writes for a raw request, until it closes the connection. */
function raw(text: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(text))
    const chunks: Buffer[] = []
    socket.on('data', (c: Buffer) => chunks.push(c))
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('latin1')))
    socket.on('error', reject)
  })
}

const encoder = new TextEncoder()

describe('the Node bridge', () => {
  it('1. writes a streamed body as it is produced, with no Content-Length', async () => {
    const release = deferred()
    handler = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode('data: first\n\n'))
            await release.promise
            controller.enqueue(encoder.encode('data: second\n\n'))
            controller.close()
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )

    const started = Date.now()
    const { req, response } = request('/stream')
    req.end()
    const res = await response
    expect(res.headers['content-length']).toBeUndefined()
    expect(res.headers['transfer-encoding']).toBe('chunked')
    expect(res.headers['content-type']).toBe('text/event-stream')

    const first = await new Promise<string>((resolve) => res.once('data', (c: Buffer) => resolve(c.toString('utf8'))))
    expect(first).toBe('data: first\n\n')
    release.resolve()
    const rest = await readAll(res)
    expect(rest.toString('utf8')).toBe('data: second\n\n')
    expect(Date.now() - started).toBeLessThan(10_000)
  })

  it('2. aborts request.signal and cancels the response stream when the client goes away', async () => {
    const aborted = deferred<unknown>()
    const cancelled = deferred<unknown>()
    handler = async (request) => {
      request.signal.addEventListener('abort', () => aborted.resolve(request.signal.reason))
      let timer: NodeJS.Timeout | undefined
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            timer = setInterval(() => controller.enqueue(encoder.encode('data: tick\n\n')), 10)
          },
          cancel(reason) {
            clearInterval(timer)
            cancelled.resolve(reason)
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      )
    }

    const { req, response } = request('/abort')
    req.end()
    const res = await response
    await new Promise<void>((resolve) => res.once('data', () => resolve()))
    req.on('error', () => undefined)
    req.destroy()

    await expect(aborted.promise).resolves.toBeDefined()
    await cancelled.promise
  })

  it('3. streams a 2 GB upload to getReader() with memory held flat', async () => {
    const SIZE = 2 * 1024 ** 3
    const CHUNK = 1024 * 1024
    const block = Buffer.alloc(CHUNK, 0x61)
    const baseline = process.memoryUsage()
    let peakArrayBuffers = baseline.arrayBuffers
    let peakRss = baseline.rss
    const sampler = setInterval(() => {
      const m = process.memoryUsage()
      peakArrayBuffers = Math.max(peakArrayBuffers, m.arrayBuffers)
      peakRss = Math.max(peakRss, m.rss)
    }, 20)

    handler = async (request) => {
      const reader = request.body!.getReader()
      let total = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.byteLength
      }
      return Response.json({ total })
    }

    let sent = 0
    const body = new Readable({
      read() {
        if (sent >= SIZE) {
          this.push(null)
          return
        }
        const n = Math.min(CHUNK, SIZE - sent)
        sent += n
        this.push(n === CHUNK ? block : block.subarray(0, n))
      },
    })

    try {
      const { req, response } = request('/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(SIZE) },
      })
      body.pipe(req)
      const res = await response
      const answer = JSON.parse((await readAll(res)).toString('utf8')) as { total: number }
      expect(res.statusCode).toBe(200)
      expect(answer.total).toBe(SIZE)
    } finally {
      clearInterval(sampler)
    }
    const growth = Math.max(peakArrayBuffers - baseline.arrayBuffers, peakRss - baseline.rss)
    // A buffered body would hold the whole 2 GB; a streamed one holds a few chunks.
    expect(growth).toBeLessThan(512 * 1024 ** 2)
  }, 120_000)

  it('4. parses a multipart upload with a file part through formData()', async () => {
    handler = async (request) => {
      const form = await request.formData()
      const file = form.get('upload')
      if (!(file instanceof File)) return Response.json({ error: 'no file' }, { status: 400 })
      return Response.json({ note: form.get('note'), name: file.name, type: file.type, text: await file.text() })
    }

    const form = new FormData()
    form.set('note', 'a field')
    form.set('upload', new File(['file body, line one\nline two'], 'notes.txt', { type: 'text/plain' }))
    const encoded = new Request('http://127.0.0.1/', { method: 'POST', body: form })
    const payload = Buffer.from(await encoded.arrayBuffer())

    const { req, response } = request('/form', {
      method: 'POST',
      headers: { 'Content-Type': encoded.headers.get('content-type')!, 'Content-Length': String(payload.length) },
    })
    req.end(payload)
    const res = await response
    expect(res.statusCode).toBe(200)
    expect(JSON.parse((await readAll(res)).toString('utf8'))).toEqual({
      note: 'a field',
      name: 'notes.txt',
      type: 'text/plain',
      text: 'file body, line one\nline two',
    })
  })

  it('5. holds back-pressure: a paused reader stops a fast stream from being pulled', async () => {
    const CHUNK = 64 * 1024
    const block = new Uint8Array(CHUNK).fill(0x62)
    let produced = 0
    const cancelled = deferred()
    handler = async () =>
      new Response(
        new ReadableStream<Uint8Array>(
          {
            pull(controller) {
              produced += CHUNK
              controller.enqueue(block)
            },
            cancel() {
              cancelled.resolve()
            },
          },
          { highWaterMark: 1 },
        ),
        { headers: { 'Content-Type': 'application/octet-stream' } },
      )

    const { req, response } = request('/firehose')
    req.end()
    const res = await response
    res.pause()
    await new Promise((resolve) => setTimeout(resolve, 300))
    const afterPause = produced
    await new Promise((resolve) => setTimeout(resolve, 300))
    // Bounded by the socket buffers, and no longer growing while nobody reads.
    expect(afterPause).toBeLessThan(64 * 1024 ** 2)
    expect(produced - afterPause).toBeLessThanOrEqual(2 * CHUNK)

    req.on('error', () => undefined)
    res.destroy()
    req.destroy()
    await cancelled.promise
  })

  it('6. leaves the global Request and Response alone', async () => {
    let seen: { isRequest: boolean; signal: boolean } | undefined
    handler = async (request) => {
      seen = { isRequest: request instanceof ORIGINAL_REQUEST, signal: request.signal instanceof AbortSignal }
      return Response.json({ ok: true })
    }
    const { req, response } = request('/globals')
    req.end()
    const res = await response
    expect(JSON.parse((await readAll(res)).toString('utf8'))).toEqual({ ok: true })
    expect(res.headers['content-type']).toBe('application/json')

    expect(globalThis.Request).toBe(ORIGINAL_REQUEST)
    expect(globalThis.Response).toBe(ORIGINAL_RESPONSE)
    expect(seen).toEqual({ isRequest: true, signal: true })
    expect(Response.json({ a: 1 })).toBeInstanceOf(ORIGINAL_RESPONSE)
  })

  it('7a. answers 500 with the one error body when the handler throws before answering', async () => {
    handler = async () => {
      throw new Error('no answer')
    }
    const { req, response } = request('/throws')
    req.end()
    const res = await response
    expect(res.statusCode).toBe(500)
    expect(res.headers['content-type']).toBe('application/json')
    expect(JSON.parse((await readAll(res)).toString('utf8'))).toEqual({ error: 'Internal server error' })
  })

  it('7b. ends the connection when the body fails after the head is sent', async () => {
    const failNow = deferred()
    handler = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode('partial'))
            await failNow.promise
            controller.error(new Error('the stream broke'))
          },
        }),
        { headers: { 'Content-Type': 'text/plain' } },
      )

    const { req, response } = request('/breaks')
    req.end()
    const res = await response
    expect(res.statusCode).toBe(200)
    const first = await new Promise<string>((resolve) => res.once('data', (c: Buffer) => resolve(c.toString('utf8'))))
    expect(first).toBe('partial')
    const ended = new Promise<string>((resolve) => {
      res.on('end', () => resolve('end'))
      res.on('error', () => resolve('error'))
      res.on('aborted', () => resolve('aborted'))
      res.on('close', () => resolve(res.complete ? 'complete' : 'incomplete'))
    })
    failNow.resolve()
    expect(['error', 'aborted', 'incomplete']).toContain(await ended)
    expect(res.complete).toBe(false)
  })

  it('8. sends no body with 204, 304 or HEAD', async () => {
    const answers: Record<string, () => Response> = {
      '/no-content': () => new Response(null, { status: 204, headers: { 'X-Case': '204' } }),
      '/not-modified': () => new Response(null, { status: 304, headers: { ETag: '"abc"' } }),
      '/head': () => new Response('a body a HEAD must not carry', { headers: { 'Content-Type': 'text/plain' } }),
    }
    handler = async (request) => answers[new URL(request.url).pathname]()

    for (const [method, path] of [
      ['GET', '/no-content'],
      ['GET', '/not-modified'],
      ['HEAD', '/head'],
    ]) {
      const wire = await raw(`${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`)
      const end = wire.indexOf('\r\n\r\n')
      expect(end).toBeGreaterThan(0)
      expect({ path, afterHead: wire.slice(end + 4) }).toEqual({ path, afterHead: '' })
    }
  })
})
