/**
 * The default security headers (server/http/security-headers.ts) are the ones
 * `next.config.js` `headers()` sent until the 5.0 port's V3 deleted it, byte
 * for byte, and a response's own header wins over the default
 * (docs/developer/features/v5-0-server.md §5.5). V2's test compared them with
 * next.config.js; with `headers()` gone the values are pinned here, copied
 * from that file as it stood at 810341c00.
 */

import { STORED_BYTES_CSP, storedBytesHeaders } from '@/lib/api/serve-stored-bytes'
import { SECURITY_HEADERS, withSecurityHeaders } from '@/server/http/security-headers'

/** next.config.js `headers()` at 810341c00: the seven static headers, then the page policy. */
const PINNED: [string, string][] = [
  ['X-DNS-Prefetch-Control', 'on'],
  ['Strict-Transport-Security', 'max-age=31536000; includeSubDomains'],
  ['X-Frame-Options', 'SAMEORIGIN'],
  ['X-Content-Type-Options', 'nosniff'],
  ['X-XSS-Protection', '1; mode=block'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Permissions-Policy', 'geolocation=(), microphone=(), camera=()'],
  [
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-eval' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; " +
      "img-src 'self' data: https:; font-src 'self' data:; " +
      "connect-src 'self' https://api.openai.com https://api.anthropic.com https://openrouter.ai; " +
      "frame-src 'self'; frame-ancestors 'self'",
  ],
]

describe('SECURITY_HEADERS', () => {
  it('equals what next.config.js headers() sent, in order', () => {
    expect(SECURITY_HEADERS.map(([name, value]) => [name, value])).toEqual(PINNED)
  })
})

describe('withSecurityHeaders', () => {
  it('adds every default header a response lacks', () => {
    const res = withSecurityHeaders(Response.json({ ok: true }))
    for (const [name, value] of SECURITY_HEADERS) expect(res.headers.get(name)).toBe(value)
  })

  it('keeps a header the response set itself', () => {
    const own = storedBytesHeaders({ mimeType: 'image/png', filename: 'a.png' })
    const res = withSecurityHeaders(new Response('bytes', { headers: own }))
    expect(res.headers.get('content-security-policy')).toBe(STORED_BYTES_CSP)
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN')
  })

  it('copies a response whose headers cannot change, keeping its status and body', async () => {
    const redirect = Response.redirect('http://localhost:3000/elsewhere', 307)
    const res = withSecurityHeaders(redirect)
    expect(res).not.toBe(redirect)
    expect(res.status).toBe(307)
    expect(res.headers.get('location')).toBe('http://localhost:3000/elsewhere')
    expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  })
})
