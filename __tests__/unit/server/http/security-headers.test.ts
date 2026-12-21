/**
 * The default security headers (server/http/security-headers.ts) are the ones
 * `next.config.js` `headers()` sends today, byte for byte, and a response's own
 * header wins over the default (docs/developer/features/v5-0-server.md §5.5).
 * The comparison with next.config.js lets V3 delete `headers()` safely.
 */

import path from 'node:path'

import { STORED_BYTES_CSP, storedBytesHeaders } from '@/lib/api/serve-stored-bytes'
import { SECURITY_HEADERS, withSecurityHeaders } from '@/server/http/security-headers'

interface NextHeaderRule {
  source: string
  headers: { key: string; value: string }[]
}

const REPO_ROOT = path.join(__dirname, '..', '..', '..', '..')
const nextConfig = require(path.join(REPO_ROOT, 'next.config.js')) as { headers: () => Promise<NextHeaderRule[]> }

describe('SECURITY_HEADERS', () => {
  it('equals what next.config.js headers() sends, in order', async () => {
    const rules = await nextConfig.headers()
    const fromNext = rules.flatMap((rule) => rule.headers.map((h) => [h.key, h.value]))
    expect(SECURITY_HEADERS.map(([name, value]) => [name, value])).toEqual(fromNext)
    expect(fromNext).toHaveLength(8)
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
