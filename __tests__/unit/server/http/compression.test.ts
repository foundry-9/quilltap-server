/**
 * The server's response compression (server/http/compression.ts):
 * gzip or Brotli for JSON and text of 1,024 bytes or more that the client
 * accepts; never an event stream, an encoded response, a stored-bytes
 * response or a HEAD (docs/developer/features/v5-0-server.md §5.5).
 */

import { brotliDecompressSync, gunzipSync } from 'node:zlib'

import { serveStoredBytes } from '@/lib/api/serve-stored-bytes'
import { chooseEncoding, compressResponse } from '@/server/http/compression'

const BIG = 'x'.repeat(4096)

function req(acceptEncoding: string | null, method = 'GET'): Request {
  const headers = acceptEncoding === null ? undefined : { 'accept-encoding': acceptEncoding }
  return new Request('http://localhost:3000/api/v1/thing', { method, headers })
}

async function bytes(res: Response): Promise<Buffer> {
  return Buffer.from(await res.arrayBuffer())
}

describe('chooseEncoding', () => {
  it('takes gzip on a tie, as a browser sends it', () => {
    expect(chooseEncoding('gzip, deflate, br, zstd')).toBe('gzip')
  })

  it('takes Brotli when it is weighed higher or is all the client accepts', () => {
    expect(chooseEncoding('gzip;q=0.5, br')).toBe('br')
    expect(chooseEncoding('br')).toBe('br')
  })

  it('takes nothing for identity, a refused coding or no header', () => {
    expect(chooseEncoding('identity')).toBeNull()
    expect(chooseEncoding('gzip;q=0, br;q=0')).toBeNull()
    expect(chooseEncoding(null)).toBeNull()
  })

  it('reads * as any coding not named', () => {
    expect(chooseEncoding('*')).toBe('gzip')
    expect(chooseEncoding('gzip;q=0, *')).toBe('br')
  })
})

describe('compressResponse', () => {
  it('gzips a JSON body of at least 1,024 bytes and drops its length', async () => {
    const body = { text: BIG }
    const res = await compressResponse(
      req('gzip, deflate, br'),
      Response.json(body, { headers: { 'Content-Length': '4107' } }),
    )
    expect(res.headers.get('content-encoding')).toBe('gzip')
    expect(res.headers.get('content-length')).toBeNull()
    expect(res.headers.get('vary')).toBe('Accept-Encoding')
    expect(JSON.parse(gunzipSync(await bytes(res)).toString('utf8'))).toEqual(body)
  })

  it('uses Brotli when the client prefers it', async () => {
    const res = await compressResponse(req('br'), new Response(BIG, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } }))
    expect(res.headers.get('content-encoding')).toBe('br')
    expect(brotliDecompressSync(await bytes(res)).toString('utf8')).toBe(BIG)
  })

  it('keeps a status, its own headers and an existing Vary', async () => {
    const res = await compressResponse(
      req('gzip'),
      new Response(BIG, { status: 201, headers: { 'Content-Type': 'text/html', Vary: 'Origin', 'X-Own': '1' } }),
    )
    expect(res.status).toBe(201)
    expect(res.headers.get('x-own')).toBe('1')
    expect(res.headers.get('vary')).toBe('Origin, Accept-Encoding')
    expect(gunzipSync(await bytes(res)).toString('utf8')).toBe(BIG)
  })

  it('reads a streamed body without buffering it whole, and compresses what follows the first 1,024 bytes', async () => {
    const chunks = Array.from({ length: 8 }, (_, i) => new TextEncoder().encode(`${i}`.repeat(300)))
    let pulled = 0
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled === chunks.length) controller.close()
        else controller.enqueue(chunks[pulled++])
      },
    })
    const res = await compressResponse(req('gzip'), new Response(source, { headers: { 'Content-Type': 'text/plain' } }))
    expect(pulled).toBeLessThan(chunks.length)
    expect(gunzipSync(await bytes(res)).toString('utf8')).toBe(chunks.map((c) => new TextDecoder().decode(c)).join(''))
  })

  it('cancels the original body when the compressed one is cancelled', async () => {
    const cancel = jest.fn()
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(2048).fill(65))
      },
      cancel,
    })
    const res = await compressResponse(req('gzip'), new Response(source, { headers: { 'Content-Type': 'text/plain' } }))
    const reader = res.body!.getReader()
    await reader.read()
    await reader.cancel('client went away')
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(cancel).toHaveBeenCalled()
  })

  it('leaves a body under 1,024 bytes as it is, with Vary', async () => {
    const res = await compressResponse(req('gzip'), Response.json({ small: true }))
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(res.headers.get('vary')).toBe('Accept-Encoding')
    expect(await res.json()).toEqual({ small: true })
  })

  it('never compresses an event stream', async () => {
    const res = await compressResponse(req('gzip'), new Response(BIG, { headers: { 'Content-Type': 'text/event-stream' } }))
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(res.headers.get('vary')).toBeNull()
    expect(await res.text()).toBe(BIG)
  })

  it('never compresses a stored-bytes response, even plain text', async () => {
    const stored = serveStoredBytes(req('gzip'), new TextEncoder().encode(BIG), { mimeType: 'text/plain', filename: 'notes.txt' })
    const res = await compressResponse(req('gzip'), stored)
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(await res.text()).toBe(BIG)
  })

  it('leaves a response that already has an encoding, a no-transform, a range or another type', async () => {
    const cases = [
      new Response(BIG, { headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' } }),
      new Response(BIG, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-transform' } }),
      new Response(BIG, { status: 206, headers: { 'Content-Type': 'text/plain', 'Content-Range': 'bytes 0-4095/9000' } }),
      new Response(BIG, { headers: { 'Content-Type': 'image/png' } }),
    ]
    for (const original of cases) {
      const res = await compressResponse(req('gzip'), original)
      expect(res).toBe(original)
    }
  })

  it('leaves a HEAD and a client that accepts no coding', async () => {
    const head = new Response(BIG, { headers: { 'Content-Type': 'text/plain' } })
    expect(await compressResponse(req('gzip', 'HEAD'), head)).toBe(head)
    const res = await compressResponse(req(null), new Response(BIG, { headers: { 'Content-Type': 'text/plain' } }))
    expect(res.headers.get('content-encoding')).toBeNull()
    expect(await res.text()).toBe(BIG)
  })
})
