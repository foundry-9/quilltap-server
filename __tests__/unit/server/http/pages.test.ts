/**
 * The pages handler (server/http/pages.ts): the security headers go on the
 * Node response before Next runs, a header Next sets itself wins, and the
 * answer tells the bridge the response is already written
 * (docs/developer/features/v5-0-server.md §5.5, last paragraph).
 */

import type { IncomingMessage, ServerResponse } from 'node:http'

import { ALREADY_SENT_HEADER } from '@/server/http/node-bridge'
import { createPagesHandler, setSecurityHeaders, type NextRequestHandler } from '@/server/http/pages'
import { SECURITY_HEADERS } from '@/server/http/security-headers'

/** The part of a `ServerResponse` the handler touches, recording what is set. */
function fakeOutgoing(opts: { headersSent?: boolean } = {}) {
  const headers = new Map<string, string>()
  const out = {
    headers,
    headersSent: opts.headersSent ?? false,
    writableEnded: false,
    ended: 0,
    hasHeader: (name: string) => headers.has(name.toLowerCase()),
    setHeader: (name: string, value: string) => {
      headers.set(name.toLowerCase(), value)
    },
    end: () => {
      out.ended++
      out.writableEnded = true
    },
  }
  return out
}

const incoming = { url: '/workspace', method: 'GET' } as unknown as IncomingMessage
const pageRequest = new Request('http://localhost:3000/workspace')

beforeEach(() => {
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('setSecurityHeaders', () => {
  it('sets every default header the Node response lacks', () => {
    const out = fakeOutgoing()
    setSecurityHeaders(out as unknown as ServerResponse)
    for (const [name, value] of SECURITY_HEADERS) expect(out.headers.get(name.toLowerCase())).toBe(value)
  })

  it('keeps a header already on the response', () => {
    const out = fakeOutgoing()
    out.setHeader('X-Frame-Options', 'DENY')
    setSecurityHeaders(out as unknown as ServerResponse)
    expect(out.headers.get('x-frame-options')).toBe('DENY')
    expect(out.headers.get('x-content-type-options')).toBe('nosniff')
  })
})

describe('createPagesHandler', () => {
  it('sets the headers, then hands the Node request and response to Next, and answers "already sent"', async () => {
    const out = fakeOutgoing()
    const seen: string[] = []
    const next = jest.fn<ReturnType<NextRequestHandler>, Parameters<NextRequestHandler>>(async (req, res) => {
      const written = res as unknown as ReturnType<typeof fakeOutgoing>
      seen.push(...SECURITY_HEADERS.map(([name]) => name).filter((name) => written.headers.has(name.toLowerCase())))
      expect(req).toBe(incoming)
      // Next sets its own value for one of ours: it wins.
      res.setHeader('X-Frame-Options', 'DENY')
    })

    const answer = await createPagesHandler(next)(pageRequest, {
      incoming,
      outgoing: out as unknown as ServerResponse,
    })

    expect(next).toHaveBeenCalledTimes(1)
    expect(seen).toEqual(SECURITY_HEADERS.map(([n]) => n))
    expect(out.headers.get('x-frame-options')).toBe('DENY')
    expect(answer.headers.get(ALREADY_SENT_HEADER)).toBe('1')
    expect(answer.body).toBeNull()
  })

  it('lets a failure before Next wrote anything reach the caller, which answers 500', async () => {
    const out = fakeOutgoing()
    const handler = createPagesHandler(async () => {
      throw new Error('render failed')
    })
    await expect(handler(pageRequest, { incoming, outgoing: out as unknown as ServerResponse })).rejects.toThrow('render failed')
    expect(out.ended).toBe(0)
  })

  it('ends the response on a failure after Next began it, and answers "already sent"', async () => {
    const out = fakeOutgoing()
    const handler = createPagesHandler(async () => {
      out.headersSent = true
      throw new Error('stream broke')
    })
    const answer = await handler(pageRequest, { incoming, outgoing: out as unknown as ServerResponse })
    expect(out.ended).toBe(1)
    expect(answer.headers.get(ALREADY_SENT_HEADER)).toBe('1')
  })
})
