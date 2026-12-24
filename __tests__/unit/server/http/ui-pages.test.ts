/**
 * Choosing the UI (server/http/pages.ts and server/main.ts; 5.0 port, spec 2
 * §5.2): `QUILLTAP_UI` is `angular` unless it says `react`, Next is loaded
 * only for `react`, and `angular` serves the build in production and the dev
 * server in development. `server/main.ts` holds what the pages are served from
 * (a `PagesSource`); each copy of `server/app.ts` builds its handler over it.
 */

import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import type { NodeBindings } from '@/server/http/node-bridge'
import { createServerRequestListener } from '@/server/app'
import {
  createPagesHandlerFor,
  handleAngularUpgrade,
  prepareAngularPages,
  resolveUi,
  type PagesSource,
} from '@/server/http/pages'
import { ANGULAR_PAGE_CONTENT_SECURITY_POLICY } from '@/server/http/security-headers'

const node = {} as NodeBindings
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

describe('resolveUi', () => {
  it.each(['react', 'React', ' react '])('reads %p as react', (value) => {
    expect(resolveUi(value)).toBe('react')
  })

  it.each([undefined, '', '  ', 'angular', 'Angular', ' angular '])('reads %p as angular', (value) => {
    expect(resolveUi(value)).toBe('angular')
  })

  it.each(['vue', 'ng', 'true', '1'])('refuses %p', (value) => {
    expect(() => resolveUi(value)).toThrow('QUILLTAP_UI must be "react" or "angular"')
  })
})

describe('prepareAngularPages and createPagesHandlerFor', () => {
  it('serves the Angular build in production', async () => {
    const source = await prepareAngularPages({ dev: false, env: {}, cwd: path.join(tmp, 'built') })
    expect(source.ui).toBe('angular')
    const res = await createPagesHandlerFor(source)(new Request('http://localhost:3000/workspace'), node)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toBe(ANGULAR_PAGE_CONTENT_SECURITY_POLICY)
    expect(await res.text()).toBe('<qt-root></qt-root>')
  })

  it('will not start in production without an Angular build', async () => {
    await expect(prepareAngularPages({ dev: false, env: {}, cwd: path.join(tmp, 'unbuilt') })).rejects.toThrow(
      'npm run build:web',
    )
  })

  it('names the Angular dev server in development', async () => {
    const source = await prepareAngularPages({ dev: true, env: { QUILLTAP_NG_DEV_URL: 'http://127.0.0.1:1' } })
    expect(source).toEqual({ ui: 'angular', devTarget: new URL('http://127.0.0.1:1') })
    expect(await prepareAngularPages({ dev: true, env: { QUILLTAP_NG_DEV_PID: '4321' } })).toMatchObject({ devServerPid: 4321 })
    expect(await prepareAngularPages({ dev: true, env: { PORT: '3005', QUILLTAP_NG_DEV_PROBLEM: 'too old' } })).toMatchObject({
      devTarget: new URL('http://127.0.0.1:4205'),
      devServerProblem: 'too old',
    })
    expect(typeof createPagesHandlerFor(source)).toBe('function')
  })

  it('stops in development on a dev server address that is not a URL', async () => {
    await expect(prepareAngularPages({ dev: true, env: { QUILLTAP_NG_DEV_URL: 'nonsense' } })).rejects.toThrow(
      'QUILLTAP_NG_DEV_URL is not a URL',
    )
  })

  it("hands a React page request to Next's handler", async () => {
    const nextHandle = jest.fn(async () => undefined)
    const outgoing = { hasHeader: () => false, setHeader: jest.fn() }
    const incoming = { url: '/salon' }
    const handler = createPagesHandlerFor({ ui: 'react', nextHandle })
    await handler(new Request('http://localhost:3000/salon'), { incoming, outgoing } as never)
    expect(nextHandle).toHaveBeenCalledWith(incoming, outgoing)
  })
})

describe('handleAngularUpgrade', () => {
  it('ends an upgrade no API path claimed, in production', async () => {
    const source = await prepareAngularPages({ dev: false, env: {}, cwd: path.join(tmp, 'built') })
    const socket = { destroy: jest.fn() }
    handleAngularUpgrade(source, { url: '/whatever' } as never, socket as never, Buffer.alloc(0))
    expect(socket.destroy).toHaveBeenCalledTimes(1)
  })

  it('ends an upgrade that arrives before the pages are prepared', () => {
    const socket = { destroy: jest.fn() }
    handleAngularUpgrade(null, { url: '/whatever' } as never, socket as never, Buffer.alloc(0))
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

      current = await prepareAngularPages({ dev: false, env: {}, cwd: path.join(tmp, 'built') })
      const page = await get(port, '/workspace')
      expect(page.status).toBe(200)
      expect(page.headers['content-security-policy']).toBe(ANGULAR_PAGE_CONTENT_SECURITY_POLICY)
      expect(page.body).toBe('<qt-root></qt-root>')
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})

describe('server/main.ts', () => {
  it('loads Next only inside the react branch, and never statically', () => {
    expect(MAIN).not.toMatch(/^import .* from 'next';?$/m)
    const loads = [...MAIN.matchAll(/import\('next'\)/g)]
    expect(loads).toHaveLength(1)
    const reactBranch = MAIN.slice(MAIN.indexOf("if (ui === 'react') {"), MAIN.indexOf('} else {', MAIN.indexOf("if (ui === 'react') {")))
    expect(reactBranch).toContain("import('next')")
    expect(reactBranch).toContain('prepareStandaloneNextConfig(process.cwd())')
    expect(reactBranch.indexOf('prepareStandaloneNextConfig')).toBeLessThan(reactBranch.indexOf('next({'))
  })

  it('reads QUILLTAP_UI once, through resolveUi', () => {
    expect([...MAIN.matchAll(/QUILLTAP_UI/g)].filter((m) => MAIN.slice(m.index - 12, m.index) === 'process.env.')).toHaveLength(1)
    expect(MAIN).toContain('resolveUi(process.env.QUILLTAP_UI)')
  })

  it('reaches server/http/pages.ts only dynamically or for types, so it holds no copy of it', () => {
    const statics = MAIN.split('\n').filter((line) => /^import /.test(line) && line.includes("'./http/pages'"))
    expect(statics).toHaveLength(1)
    expect(statics[0].startsWith('import type ')).toBe(true)
  })
})
