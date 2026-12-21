/**
 * Choosing the UI (server/http/pages.ts `createUiPages`; 5.0 port, spec 2
 * §5.2): `QUILLTAP_UI` is `react` unless it says `angular`, Next is loaded
 * only for `react`, and `angular` serves the build in production and the dev
 * server in development.
 */

import fs from 'node:fs'
import type { Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'

import type { NodeBindings } from '@/server/http/node-bridge'
import { createUiPages, resolveUi } from '@/server/http/pages'
import { ANGULAR_PAGE_CONTENT_SECURITY_POLICY } from '@/server/http/security-headers'

const nextCalls: unknown[] = []
const prepare = jest.fn(async () => undefined)
const nextHandle = jest.fn(async () => undefined)

jest.mock('next', () => ({
  __esModule: true,
  default: (options: unknown) => {
    nextCalls.push(options)
    return { prepare, getRequestHandler: () => nextHandle }
  },
}))

const server = {} as Server
const node = {} as NodeBindings
const base = { dev: false, hostname: '127.0.0.1', port: 3000, server }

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
  nextCalls.length = 0
  prepare.mockClear()
  jest.spyOn(console, 'info').mockImplementation(() => undefined)
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
})

afterEach(() => {
  jest.restoreAllMocks()
})

describe('resolveUi', () => {
  it.each([undefined, '', '  ', 'react', 'React', ' react '])('reads %p as react', (value) => {
    expect(resolveUi(value)).toBe('react')
  })

  it.each(['angular', 'Angular', ' angular '])('reads %p as angular', (value) => {
    expect(resolveUi(value)).toBe('angular')
  })

  it.each(['vue', 'ng', 'true', '1'])('refuses %p', (value) => {
    expect(() => resolveUi(value)).toThrow('QUILLTAP_UI must be "react" or "angular"')
  })
})

describe('createUiPages', () => {
  it('serves React through Next when QUILLTAP_UI is unset, with no upgrade handler of its own', async () => {
    const ui = await createUiPages({ ...base, dev: true, env: {} })
    expect(ui.ui).toBe('react')
    expect(nextCalls).toEqual([{ dev: true, hostname: '127.0.0.1', port: 3000, httpServer: server }])
    expect(ui.upgrade).toBeUndefined()
    await ui.prepare()
    expect(prepare).toHaveBeenCalledTimes(1)
  })

  it('serves React through Next when QUILLTAP_UI is react', async () => {
    const ui = await createUiPages({ ...base, env: { QUILLTAP_UI: 'react' } })
    expect(ui.ui).toBe('react')
    expect(nextCalls).toHaveLength(1)
  })

  it('stops on any other value, before Next is made', async () => {
    await expect(createUiPages({ ...base, env: { QUILLTAP_UI: 'svelte' } })).rejects.toThrow('QUILLTAP_UI must be')
    expect(nextCalls).toHaveLength(0)
  })

  it('serves the Angular build in production, and never makes Next', async () => {
    const ui = await createUiPages({ ...base, env: { QUILLTAP_UI: 'angular' }, cwd: path.join(tmp, 'built') })
    expect(ui.ui).toBe('angular')
    await expect(async () => ui.handler(new Request('http://localhost:3000/'), node)).rejects.toThrow(
      'before the Angular build was read',
    )
    await ui.prepare()
    const res = await ui.handler(new Request('http://localhost:3000/workspace'), node)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-security-policy')).toBe(ANGULAR_PAGE_CONTENT_SECURITY_POLICY)
    expect(await res.text()).toBe('<qt-root></qt-root>')
    expect(nextCalls).toHaveLength(0)
    expect(prepare).not.toHaveBeenCalled()
  })

  it('ends an upgrade no API path claimed, in production', async () => {
    const ui = await createUiPages({ ...base, env: { QUILLTAP_UI: 'angular' }, cwd: path.join(tmp, 'built') })
    const socket = { destroy: jest.fn() }
    ui.upgrade?.({ url: '/whatever' } as never, socket as never, Buffer.alloc(0))
    expect(socket.destroy).toHaveBeenCalledTimes(1)
  })

  it('will not start in production without an Angular build', async () => {
    const ui = await createUiPages({ ...base, env: { QUILLTAP_UI: 'angular' }, cwd: path.join(tmp, 'unbuilt') })
    await expect(ui.prepare()).rejects.toThrow('npm run build:web')
  })

  it('serves the Angular dev server in development, with its reload socket, and never makes Next', async () => {
    const ui = await createUiPages({
      ...base,
      dev: true,
      env: { QUILLTAP_UI: 'angular', QUILLTAP_NG_DEV_URL: 'http://127.0.0.1:1' },
    })
    expect(ui.ui).toBe('angular')
    expect(typeof ui.upgrade).toBe('function')
    await ui.prepare()
    expect(nextCalls).toHaveLength(0)
  })

  it('stops in development on a dev server address that is not a URL', async () => {
    await expect(
      createUiPages({ ...base, dev: true, env: { QUILLTAP_UI: 'angular', QUILLTAP_NG_DEV_URL: 'nonsense' } }),
    ).rejects.toThrow('QUILLTAP_NG_DEV_URL is not a URL')
  })
})
