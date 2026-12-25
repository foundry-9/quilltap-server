/**
 * The pages (server/http/pages.ts and server/main.ts; 5.0 port, spec 2 §5.2):
 * the Angular build in production, its dev server in development.
 * `server/main.ts` holds what the pages are served from (a `PagesSource`);
 * each copy of `server/app.ts` builds its handler over it.
 */

import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { createServerRequestListener } from '@/server/app'
import {
  createPagesHandler,
  handlePageUpgrade,
  preparePages,
  type PagesSource,
} from '@/server/http/pages'
import { PAGE_CONTENT_SECURITY_POLICY } from '@/server/http/security-headers'

const MAIN = fs.readFileSync(path.join(process.cwd(), 'server', 'main.ts'), 'utf8')

/** One GET over node:http (Jest replaces the global fetch). */
function get(port: number, urlPath: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: urlPath, headers: { host: `127.0.0.1:${port}` } }, (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => (body += chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
      })
      .on('error', reject)
  })
}

let tmp: string

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-ui-pages-'))
  fs.mkdirSync(path.join(tmp, 'built', 'dist', 'web'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'built', 'dist', 'web', 'index.html'), '<qt-root></qt-root>')
  fs.mkdirSync(path.join(tmp, 'unbuilt'), { recursive: true })
})

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

beforeEach(() => {
  jest.spyOn(console, 'info').mockImplementation(() => undefined)
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('preparePages and createPagesHandler', () => {
  it('serves the Angular build in production', async () => {
    const source = await preparePages({ dev: false, env: {}, cwd: path.join(tmp, 'built') })
    const res = await createPagesHandler(source)(new Request('http://localhost:3000/workspace'))
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('<qt-root></qt-root>')
  })

  it('will not start in production without an Angular build', async () => {
    await expect(preparePages({ dev: false, env: {}, cwd: path.join(tmp, 'unbuilt') })).rejects.toThrow(
      'npm run build:web',
    )
  })

  it('names the Angular dev server in development', async () => {
    const source = await preparePages({ dev: true, env: { QUILLTAP_NG_DEV_URL: 'http://127.0.0.1:1' } })
    expect(source).toEqual({ devTarget: new URL('http://127.0.0.1:1') })
    expect(await preparePages({ dev: true, env: { QUILLTAP_NG_DEV_PID: '4321' } })).toMatchObject({ devServerPid: 4321 })
    expect(await preparePages({ dev: true, env: { PORT: '3005', QUILLTAP_NG_DEV_PROBLEM: 'too old' } })).toMatchObject({
      devTarget: new URL('http://127.0.0.1:4205'),
      devServerProblem: 'too old',
    })
    expect(typeof createPagesHandler(source)).toBe('function')
  })

  it('stops in development on a dev server address that is not a URL', async () => {
    await expect(preparePages({ dev: true, env: { QUILLTAP_NG_DEV_URL: 'nonsense' } })).rejects.toThrow(
      'QUILLTAP_NG_DEV_URL is not a URL',
    )
  })
})

describe('handlePageUpgrade', () => {
  it('ends an upgrade no API path claimed, in production', async () => {
    const source = await preparePages({ dev: false, env: {}, cwd: path.join(tmp, 'built') })
    const socket = { destroy: jest.fn() }
    handlePageUpgrade(source, { url: '/whatever' } as never, socket as never, Buffer.alloc(0))
    expect(socket.destroy).toHaveBeenCalledTimes(1)
  })

  it('ends an upgrade that arrives before the pages are prepared', () => {
    const socket = { destroy: jest.fn() }
    handlePageUpgrade(null, { url: '/whatever' } as never, socket as never, Buffer.alloc(0))
    expect(socket.destroy).toHaveBeenCalledTimes(1)
  })
})

describe('createServerRequestListener', () => {
  it('answers 500 until there is a source, then serves the pages from it', async () => {
    let current: PagesSource | null = null
    const server = http.createServer(createServerRequestListener(() => current))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    try {
      jest.spyOn(console, 'error').mockImplementation(() => undefined)
      const early = await get(port, '/workspace')
      expect(early.status).toBe(500)

      current = await preparePages({ dev: false, env: {}, cwd: path.join(tmp, 'built') })
      const page = await get(port, '/workspace')
      expect(page.status).toBe(200)
      expect(page.headers['content-security-policy']).toBe(PAGE_CONTENT_SECURITY_POLICY)
      expect(page.body).toBe('<qt-root></qt-root>')
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('server/main.ts', () => {
  it('reaches server/http/pages.ts only dynamically or for types, so it holds no copy of it', () => {
    const statics = MAIN.split('\n').filter((line) => /^import /.test(line) && line.includes("'./http/pages'"))
    expect(statics).toHaveLength(1)
    expect(statics[0].startsWith('import type ')).toBe(true)
  })
})
