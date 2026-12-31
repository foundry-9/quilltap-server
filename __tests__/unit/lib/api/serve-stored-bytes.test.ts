/**
 * `serveStoredBytes` decides how a browser may treat stored bytes: only
 * passive types (raster images, PDF, plain text) are ever inline; active
 * types are labelled `application/octet-stream` (SVG keeps its own type so
 * image contexts can decode it, but is always an attachment); and every
 * response is `nosniff` with a restrictive CSP. It also decides how long a
 * browser may keep them: the fences at the end fail on a cache rule written by
 * hand anywhere else. The mount-point blob route is exercised end to end.
 */

jest.mock('@/lib/logger', () => {
  const mock: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  mock.child = jest.fn(() => mock)
  return { logger: mock }
})

import { defineFence } from '../../../helpers/fence'
import {
  STORED_BYTES_CSP,
  STORED_PDF_CSP,
  notModifiedResponse,
  serveStoredBytes,
  servedContentType,
  servedDisposition,
  storedBytesETag,
} from '@/lib/api/serve-stored-bytes'
import { GET as blobsGet } from '@/server/routes/v1/mount-points/[id]/blobs/[...path]/route'
import { withSecurityHeaders } from '@/server/http/security-headers'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { fakeRepositories } from '@/__tests__/helpers/fake-repositories'
import {
  createMockRepositoryContainer,
  setupAuthMocks,
} from '@/__tests__/unit/lib/fixtures/mock-repositories'

describe('servedDisposition', () => {
  it.each(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'application/pdf', 'text/plain; charset=utf-8'])(
    'serves %s inline when asked',
    (mime) => {
      expect(servedDisposition(mime, 'inline')).toBe('inline')
      expect(servedDisposition(mime, 'attachment')).toBe('attachment')
    }
  )

  it.each(['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', 'application/javascript', 'text/markdown', 'application/json', 'font/woff2', '', null, undefined])(
    'serves %p as an attachment regardless of the request',
    (mime) => {
      expect(servedDisposition(mime, 'inline')).toBe('attachment')
    }
  )

  it('is case- and parameter-insensitive', () => {
    expect(servedDisposition('IMAGE/PNG', 'inline')).toBe('inline')
    expect(servedDisposition('Text/HTML; charset=utf-8', 'inline')).toBe('attachment')
  })
})

describe('servedContentType', () => {
  it('relabels active types as octet-stream', () => {
    for (const mime of ['text/html', 'TEXT/HTML; charset=utf-8', 'application/xhtml+xml', 'text/xml', 'application/xml', 'application/javascript', 'text/javascript', 'application/atom+xml', 'application/wasm']) {
      expect(servedContentType(mime)).toBe('application/octet-stream')
    }
  })

  it('keeps SVG labelled as an image so <img> and CSS can decode it', () => {
    expect(servedContentType('image/svg+xml')).toBe('image/svg+xml')
  })

  it('keeps passive and unknown types as stored, defaulting a missing one', () => {
    expect(servedContentType('image/webp')).toBe('image/webp')
    expect(servedContentType('text/plain; charset=utf-8')).toBe('text/plain; charset=utf-8')
    expect(servedContentType('application/json')).toBe('application/json')
    expect(servedContentType('')).toBe('application/octet-stream')
    expect(servedContentType(undefined)).toBe('application/octet-stream')
  })
})

const BYTES = new Uint8Array([1, 2, 3, 4])
const ask = (query = '', headers: Record<string, string> = {}) =>
  new Request(`http://localhost:3000/api/v1/files/f-1${query}`, { headers })
const serve = (options: Parameters<typeof serveStoredBytes>[2]) => serveStoredBytes(ask(), BYTES, options).headers

describe('the headers of stored bytes', () => {
  it('always sends nosniff and the sandbox CSP', () => {
    const headers = serve({ mimeType: 'image/png', filename: 'a.png' })
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(headers.get('Content-Security-Policy')).toBe(STORED_BYTES_CSP)
    expect(headers.get('Content-Security-Policy')?.startsWith('sandbox;')).toBe(true)
    expect(headers.get('Content-Disposition')).toBe('inline; filename="a.png"')
    expect(headers.get('Content-Length')).toBe('4')
  })

  it('omits sandbox only for an inline PDF', () => {
    expect(serve({ mimeType: 'application/pdf', filename: 'a.pdf' }).get('Content-Security-Policy')).toBe(STORED_PDF_CSP)
    expect(
      serve({ mimeType: 'application/pdf', filename: 'a.pdf', requested: 'attachment' }).get('Content-Security-Policy')
    ).toBe(STORED_BYTES_CSP)
  })

  it('lets extra headers through but never over the rules', () => {
    const headers = serve({
      mimeType: 'text/html',
      filename: 'page.html',
      extra: {
        'X-Blob-Sha256': 'abc', 'Content-Type': 'text/html', 'Content-Security-Policy': '',
        'cache-control': 'private, max-age=3600', etag: '"mine"',
      },
    })
    expect(headers.get('X-Blob-Sha256')).toBe('abc')
    expect(headers.get('Content-Type')).toBe('application/octet-stream')
    expect(headers.get('Content-Security-Policy')).toBe(STORED_BYTES_CSP)
    expect(headers.get('Content-Disposition')).toBe('attachment; filename="page.html"')
    expect(headers.get('Cache-Control')).toBe('private, no-cache')
    expect(headers.get('ETag')).not.toBe('"mine"')
  })
})

describe('how long a browser may keep stored bytes', () => {
  const PNG = { mimeType: 'image/png', filename: 'a.png' }
  const forever = { versionParam: 'v', version: '1.2.0' }

  it('makes the tag from the bytes, and answers 304 only to the same ones', () => {
    const first = serveStoredBytes(ask(), BYTES, PNG)
    expect(first.status).toBe(200)
    expect(first.headers.get('Cache-Control')).toBe('private, no-cache')
    const asked = ask('', { 'If-None-Match': first.headers.get('ETag')! })
    expect(serveStoredBytes(asked, new Uint8Array(BYTES), PNG).status).toBe(304)
    expect(serveStoredBytes(asked, new Uint8Array([1, 2, 3, 5]), PNG).status).toBe(200)
  })

  it('takes the tag of a caller that knows it before the read, and makes one when that caller has none', () => {
    const validator = storedBytesETag('abc', 4)
    expect(serveStoredBytes(ask(), BYTES, { ...PNG, validator }).headers.get('ETag')).toBe(validator)
    expect(serveStoredBytes(ask(), BYTES, { ...PNG, validator: undefined }).headers.get('ETag')).toMatch(/^"[0-9a-f]{64}-4"$/)
  })

  it.each([
    ['image/png', 'inline'], ['application/pdf', 'inline'], ['application/pdf', 'attachment'], ['image/svg+xml', 'inline'],
  ] as const)('a 304 for %s (%s) carries the page rules of the answer it stands for', (mimeType, requested) => {
    // A browser lays a 304's headers over the copy it kept, and the server adds its page defaults where one is missing.
    const options = { mimeType, filename: 'a', requested }
    const first = withSecurityHeaders(serveStoredBytes(ask(), BYTES, options))
    const etag = first.headers.get('ETag')!
    for (const again of [
      withSecurityHeaders(serveStoredBytes(ask('', { 'If-None-Match': etag }), BYTES, options)),
      withSecurityHeaders(notModifiedResponse(etag, options)),
    ]) {
      expect(again.status).toBe(304)
      for (const [name, value] of again.headers) expect([name, value]).toEqual([name, first.headers.get(name)])
    }
  })

  it('answers a caller that has no request', () => {
    expect(serveStoredBytes(undefined, BYTES, { ...PNG, forever }).headers.get('Cache-Control')).toBe('private, no-cache')
  })

  it.each([
    ['?v=1.2.0', 'public, max-age=31536000, immutable'],
    ['?v=1.1.0', 'private, no-cache'],
    ['?v=', 'private, no-cache'],
    ['', 'private, no-cache'],
  ])('may be kept for good only under the version served: %p', (query, cacheControl) => {
    const res = serveStoredBytes(ask(query), BYTES, { ...PNG, forever })
    expect(res.headers.get('Cache-Control')).toBe(cacheControl)
    const again = serveStoredBytes(ask(query, { 'If-None-Match': res.headers.get('ETag')! }), BYTES, { ...PNG, forever })
    expect([again.status, again.headers.get('Cache-Control')]).toEqual([304, cacheControl])
  })

  it('is never for good when the version is not known, whatever the address says', () => {
    const res = serveStoredBytes(ask('?v='), BYTES, { ...PNG, forever: { versionParam: 'v', version: '' } })
    expect(res.headers.get('Cache-Control')).toBe('private, no-cache')
  })
})

describe('GET /api/v1/mount-points/[id]/blobs/[...path]', () => {
  const mockRepos = createMockRepositoryContainer()

  async function fetchBlob(name: string, storedMimeType: string, query = ''): Promise<Response> {
    jest.mocked(getRepositories).mockReturnValue(mockRepos as never)
    jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos as never)
    setupAuthMocks(jest.mocked(getServerSession) as never, mockRepos)
    const { container } = fakeRepositories({
      docMountPoints: { findById: async () => ({ id: 'm-1', mountType: 'database', enabled: true }) as never },
      docMountBlobs: {
        findByMountPointAndPath: jest.fn(async () => ({
          id: 'blob-1',
          storedMimeType,
          sizeBytes: 5,
          sha256: 'sha-1',
          originalFileName: name,
        })) as never,
        readData: jest.fn(async () => Buffer.from('<b>x</b>')),
      },
    })
    Object.assign(mockRepos, { docMountPoints: container.docMountPoints, docMountBlobs: container.docMountBlobs })
    return blobsGet(
      new Request(`http://localhost:3000/api/v1/mount-points/m-1/blobs/notes/${name}${query}`),
      { params: Promise.resolve({ id: 'm-1', path: ['notes', name] }) } as never
    )
  }

  it('serves a stored text/html blob as an octet-stream attachment', async () => {
    const response = await fetchBlob('page.html', 'text/html')
    expect(response.headers.get('Content-Type')).toBe('application/octet-stream')
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="page.html"')
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(response.headers.get('Content-Security-Policy')).toBe(STORED_BYTES_CSP)
    expect(response.headers.get('X-Blob-Sha256')).toBe('sha-1')
  })

  it('serves an SVG blob as an image/svg+xml attachment', async () => {
    const response = await fetchBlob('logo.svg', 'image/svg+xml')
    expect(response.headers.get('Content-Type')).toBe('image/svg+xml')
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="logo.svg"')
  })

  it('still serves a raster image inline', async () => {
    const response = await fetchBlob('a.webp', 'image/webp')
    expect(response.headers.get('Content-Type')).toBe('image/webp')
    expect(response.headers.get('Content-Disposition')).toBe('inline; filename="a.webp"')
  })
})

// The app's own built files (`server/http/static.ts`) are not stored bytes, and are outside both fences.

defineFence({
  name: 'cache rules by hand',
  door: 'serveStoredBytes (lib/api/serve-stored-bytes.ts), which decides how long a browser may keep stored bytes',
  roots: ['server/routes', 'lib'],
  sees: ['lib/api/serve-stored-bytes.ts', 'server/routes/v1/files/[id]/actions/thumbnail.ts', 'lib/themes/drafts/serve.ts'],
  // Any naming of the header but a read of it: an object key, `headers.set(…)`, an assignment, a pair.
  find: /(?<!\b(?:get|has)\(\s*)(['"`])cache-control\1/gi,
  allowed: {
    'lib/api/serve-stored-bytes.ts': 'the door itself',
    'lib/api/agent-run-stream.ts': { reason: 'an event stream, which is never kept', matches: 1 },
    'lib/services/chat-message/request-helpers.ts': { reason: 'an event stream, which is never kept', matches: 1 },
    'lib/system-tools/ai-import.ts': { reason: 'an event stream, which is never kept', matches: 1 },
    'lib/system-tools/export.ts': { reason: 'an export built for this one request', matches: 1 },
    'server/routes/v1/api-keys/route.ts': { reason: 'the key list, as JSON of the moment', matches: 1 },
    'server/routes/v1/brahma-console/[id]/messages/route.ts': { reason: 'an event stream, which is never kept', matches: 1 },
    'server/routes/v1/calliope/[id]/messages/route.ts': { reason: 'an event stream, which is never kept', matches: 1 },
    'server/routes/v1/characters/[id]/handlers/post.ts': { reason: 'an event stream, which is never kept', matches: 1 },
    'server/routes/v1/characters/handlers/post.ts': { reason: 'an event stream, which is never kept', matches: 1 },
    'server/routes/v1/chats/[id]/actions/export-markdown.ts': { reason: 'an export built for this one request', matches: 1 },
    'server/routes/v1/chats/[id]/actions/memories.ts': { reason: 'an event stream, which is never kept', matches: 1 },
    'server/routes/v1/help-chats/[id]/messages/route.ts': { reason: 'an event stream, which is never kept', matches: 1 },
    'server/routes/v1/system/agent-runs/route.ts': { reason: 'the runs of this moment, as JSON', matches: 1 },
    'server/routes/v1/system/startup-status/route.ts': { reason: 'the state of this moment, as JSON', matches: 1 },
    'server/routes/v1/system/status/route.ts': { reason: 'the state of this moment, as JSON', matches: 1 },
  },
  catches: [
    "return new Response(bytes, { headers: { 'Cache-Control': 'private, no-cache' } })",
    "response.headers.set('cache-control', rule)",
    "headers['Cache-Control'] = rule",
  ],
  passes: ["const rule = upstream.headers.get('Cache-Control')", 'return serveStoredBytes(request, bytes, { mimeType, filename })'],
})

defineFence({
  name: 'bytes kept for a time',
  door: 'serveStoredBytes with `forever`, for an address that names the version it serves',
  roots: ['server/routes', 'lib'],
  sees: ['lib/api/serve-stored-bytes.ts', 'server/routes/themes/assets/[...path]/route.ts'],
  find: /\b(?:s-maxage|max-age)\s*=/gi,
  allowed: { 'lib/api/serve-stored-bytes.ts': { reason: 'the door itself, for an address that names its version', matches: 1 } },
  catches: ["const KEEP = 'private, max-age=3600'"],
  passes: ["flush(session, 'max-age')"],
})
