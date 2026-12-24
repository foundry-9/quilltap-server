/**
 * The Angular build as static files (server/http/static.ts; 5.0 port, spec 2
 * §5.2): the files are listed once, a request is answered from the list, a
 * hashed bundle is immutable and everything else is revalidated, an address
 * that is no file gets index.html, and a missing asset is a 404.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  contentTypeOf,
  createStaticHandler,
  findStaticRoot,
  IMMUTABLE_CACHE_CONTROL,
  isHashedBuildFile,
  REVALIDATE_STATIC_CACHE_CONTROL,
  scanStaticRoot,
} from '@/server/http/static'

const INDEX = '<!doctype html><html><body><qt-root></qt-root></body></html>'
const BUNDLE = 'console.log("the app")'

let tmp: string
let root: string
let handle: (request: Request) => Promise<Response>

function write(base: string, rel: string, content: string): void {
  const file = path.join(base, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

const get = (url: string, init?: RequestInit) => handle(new Request(`http://localhost:3000${url}`, init))

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-static-'))
  root = path.join(tmp, 'build')
  write(root, 'index.html', INDEX)
  write(root, 'main-CVINPVJK.js', BUNDLE)
  write(root, 'styles-4Q2L4AGR.css', 'body{}')
  write(root, 'media/inter-ABCDEFGH.woff2', 'font')
  write(root, 'fonts/Inter-SemiBold.woff2', 'font')
  write(root, 'fonts/copied-ABCDEFGH.js', 'copied from public/')
  write(root, 'pdf.worker.mjs', 'worker')
  write(root, 'icon.svg', '<svg/>')
  write(root, 'a b/file name.txt', 'spaced')
  // Outside the build: must never be reachable.
  write(tmp, 'secret.txt', 'outside the build')
  handle = createStaticHandler(await scanStaticRoot(root))
})

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('scanStaticRoot', () => {
  it('lists every file under its URL path, and nothing outside the root', async () => {
    const files = await scanStaticRoot(root)
    expect([...files.keys()].sort()).toEqual([
      '/a b/file name.txt',
      '/fonts/Inter-SemiBold.woff2',
      '/fonts/copied-ABCDEFGH.js',
      '/icon.svg',
      '/index.html',
      '/main-CVINPVJK.js',
      '/media/inter-ABCDEFGH.woff2',
      '/pdf.worker.mjs',
      '/styles-4Q2L4AGR.css',
    ])
  })

  it('does not follow a symbolic link out of the build', async () => {
    const linked = path.join(tmp, 'linked')
    write(linked, 'index.html', INDEX)
    fs.symlinkSync(path.join(tmp, 'secret.txt'), path.join(linked, 'secret.txt'))
    fs.symlinkSync(tmp, path.join(linked, 'up'))
    expect([...(await scanStaticRoot(linked)).keys()]).toEqual(['/index.html'])
  })
})

describe('isHashedBuildFile', () => {
  // Names from a real `ng build`: the entry bundles, lazy chunks with every
  // character their hash may hold, and the style sheet's fonts.
  it.each([
    '/main-CVINPVJK.js',
    '/styles-4Q2L4AGR.css',
    '/chunk-CstcX4c5.js',
    '/chunk-m1QPJXwM.js',
    '/chunk-VUoPa-uk.js',
    '/chunk-r2p_JXVN.js',
    '/chunk--5jcqDhG.js',
    '/chunk-0Yug--Hn.js',
    '/chunk-B26pK76_.js',
    '/chunk-m1QPJXwM.js.map',
    '/main-CVINPVJK.js.map',
    '/media/KaTeX_AMS-Regular-U6PRYMIZ.woff2',
    '/media/KaTeX_Main-Bold-2GA4IZIN.woff',
    '/media/KaTeX_Size2-Regular-222HN3GT.ttf',
  ])('takes %s as hashed', (urlPath) => expect(isHashedBuildFile(urlPath)).toBe(true))

  it.each([
    '/index.html',
    '/3rdpartylicenses.txt',
    '/pdf.worker.mjs',
    '/icon.svg',
    '/quill.svg',
    '/emoji/emoji-index.v2.json',
    '/unicode/unicode-index.v1.json',
    '/schemas/qtap-export.schema.json',
    '/images/icons/check-circle.svg',
    '/images/avatars/calliope-avatar.webp',
    '/fonts/Inter-SemiBold.woff2',
    '/fonts/copied-ABCDEFGH.js',
    '/fonts/chunk-m1QPJXwM.js',
    '/main.js',
    '/main-abcdefgh.js',
    '/chunk-short.js',
    '/chunk-toolong123.js',
    '/chunk-m1QPJXwM.mjs',
    '/my-settings.js',
    '/pdf-ABCDEFGH.js',
    '/media/picture-of-the-day.webp',
  ])('does not take %s as hashed', (urlPath) => expect(isHashedBuildFile(urlPath)).toBe(false))

  it('takes no file of public/ as hashed: they are copied to the build under their own names', async () => {
    const copied = [...(await scanStaticRoot(path.resolve(__dirname, '../../../../public'))).keys()]
    expect(copied.length).toBeGreaterThan(100)
    expect(copied).toContain('/pdf.worker.mjs')
    expect(copied.filter(isHashedBuildFile)).toEqual([])
  })
})

describe('contentTypeOf', () => {
  it('knows the build\'s file types and falls back to octet-stream', () => {
    expect(contentTypeOf('index.html')).toBe('text/html; charset=utf-8')
    expect(contentTypeOf('main-CVINPVJK.js')).toBe('text/javascript; charset=utf-8')
    expect(contentTypeOf('pdf.worker.MJS')).toBe('text/javascript; charset=utf-8')
    expect(contentTypeOf('icon.svg')).toBe('image/svg+xml')
    expect(contentTypeOf('x.woff2')).toBe('font/woff2')
    expect(contentTypeOf('x.unknown')).toBe('application/octet-stream')
  })
})

describe('the static handler', () => {
  it('serves index.html at /, revalidated, with the Angular policy', async () => {
    const res = await get('/')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe(REVALIDATE_STATIC_CACHE_CONTROL)
    expect(res.headers.get('etag')).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]+"$/)
    expect(res.headers.get('content-length')).toBe(String(INDEX.length))
    expect(await res.text()).toBe(INDEX)
  })

  it('serves a hashed bundle as immutable', async () => {
    const res = await get('/main-CVINPVJK.js')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe(IMMUTABLE_CACHE_CONTROL)
    expect(await res.text()).toBe(BUNDLE)
  })

  it('revalidates a file copied from public/, even one whose name looks hashed', async () => {
    expect((await get('/pdf.worker.mjs')).headers.get('cache-control')).toBe(REVALIDATE_STATIC_CACHE_CONTROL)
    expect((await get('/fonts/copied-ABCDEFGH.js')).headers.get('cache-control')).toBe(REVALIDATE_STATIC_CACHE_CONTROL)
    expect((await get('/media/inter-ABCDEFGH.woff2')).headers.get('cache-control')).toBe(IMMUTABLE_CACHE_CONTROL)
  })

  it('answers 304 to a matching If-None-Match, with the validators and no body', async () => {
    const etag = (await get('/main-CVINPVJK.js')).headers.get('etag') as string
    const res = await get('/main-CVINPVJK.js', { headers: { 'If-None-Match': etag } })
    expect(res.status).toBe(304)
    expect(res.headers.get('etag')).toBe(etag)
    expect(res.headers.get('cache-control')).toBe(IMMUTABLE_CACHE_CONTROL)
    expect(await res.text()).toBe('')
    expect((await get('/main-CVINPVJK.js', { headers: { 'If-None-Match': 'W/"other"' } })).status).toBe(200)
  })

  it('answers HEAD with the headers and no body', async () => {
    const res = await get('/main-CVINPVJK.js', { method: 'HEAD' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-length')).toBe(String(BUNDLE.length))
    expect(res.body).toBeNull()
  })

  it.each(['/workspace', '/workspace/characters/abc', '/setup/quick', '/salon/', '/.env'])(
    'answers the app address %s with index.html',
    async (address) => {
      const res = await get(`${address}?open=home`)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(res.headers.get('cache-control')).toBe(REVALIDATE_STATIC_CACHE_CONTROL)
      expect(await res.text()).toBe(INDEX)
    },
  )

  it.each(['/chunk-3F2A9C1B.js', '/fonts/nope.woff2', '/workspace/picture.png', '/favicon.ico'])(
    'answers the missing asset %s with 404, never index.html',
    async (asset) => {
      const res = await get(asset)
      expect(res.status).toBe(404)
      expect(res.headers.get('content-type')).toBe('text/plain; charset=utf-8')
      expect(await res.text()).toBe('Not Found')
    },
  )

  it('decodes a percent-encoded path', async () => {
    const res = await get('/a%20b/file%20name.txt')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('spaced')
  })

  it.each(['/..%2fsecret.txt', '/%2e%2e/secret.txt', '/fonts/..%2f..%2fsecret.txt', '/..%5csecret.txt'])(
    'never reaches outside the build (%s)',
    async (attempt) => {
      const res = await get(attempt)
      expect(res.status).toBe(404)
      expect(await res.text()).not.toContain('outside the build')
    },
  )

  it('answers 400 to a path that is not valid percent-encoding', async () => {
    expect((await get('/%E0%A4%A')).status).toBe(400)
  })

  it.each(['POST', 'PUT', 'DELETE', 'PATCH'])('refuses %s with 405 and Allow', async (method) => {
    const res = await get('/workspace', { method })
    expect(res.status).toBe(405)
    expect(res.headers.get('allow')).toBe('GET, HEAD')
  })

  it('cannot be built over a directory with no index.html', async () => {
    const empty = path.join(tmp, 'empty')
    write(empty, 'main-CVINPVJK.js', BUNDLE)
    expect(() => createStaticHandler(new Map())).toThrow('no index.html')
    const files = await scanStaticRoot(empty)
    expect(() => createStaticHandler(files)).toThrow('no index.html')
  })
})

describe('findStaticRoot', () => {
  it('takes <cwd>/web when it holds an index.html (the release package)', async () => {
    const cwd = path.join(tmp, 'package')
    write(cwd, 'web/index.html', INDEX)
    write(cwd, 'dist/web/index.html', INDEX)
    expect(await findStaticRoot(cwd)).toBe(path.join(cwd, 'web'))
  })

  it('takes <cwd>/dist/web in a checkout, where web/ holds the sources', async () => {
    const cwd = path.join(tmp, 'checkout')
    write(cwd, 'web/src/index.html', INDEX)
    write(cwd, 'dist/web/index.html', INDEX)
    expect(await findStaticRoot(cwd)).toBe(path.join(cwd, 'dist', 'web'))
  })

  it('answers null when there is no build', async () => {
    const cwd = path.join(tmp, 'nothing')
    write(cwd, 'web/src/index.html', INDEX)
    expect(await findStaticRoot(cwd)).toBeNull()
  })
})
