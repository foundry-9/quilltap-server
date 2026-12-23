/**
 * The Angular dev server as a child of `npm run dev` (server/dev-angular.ts):
 * when one is started, and that it stops when asked. A small Node script
 * stands in for `ng`.
 */

import fs from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { isAnswering, nodeProblem, planAngularDev, startAngularDevServer } from '@/server/dev-angular'

describe('planAngularDev', () => {
  it.each([undefined, '', 'angular'])('starts ng serve on the default address when QUILLTAP_UI is %p', (ui) => {
    expect(planAngularDev({ QUILLTAP_UI: ui })).toEqual({
      kind: 'local',
      url: new URL('http://127.0.0.1:4200'),
      ngArgs: ['serve', '--host', '127.0.0.1', '--port', '4200'],
    })
  })

  it('gives a server on another port its own', () => {
    expect(planAngularDev({ PORT: '3005' })).toMatchObject({ url: new URL('http://127.0.0.1:4205') })
  })

  it.each([
    ['http://localhost:4300', ['serve', '--host', 'localhost', '--port', '4300']],
    ['http://[::1]:4300', ['serve', '--host', '::1', '--port', '4300']],
  ])('starts it where QUILLTAP_NG_DEV_URL=%s says', (url, ngArgs) => {
    expect(planAngularDev({ QUILLTAP_NG_DEV_URL: url })).toMatchObject({ kind: 'local', ngArgs })
  })

  it.each(['http://192.168.1.20:4200', 'https://127.0.0.1:4200'])('starts none for %s, which it could not serve', (url) => {
    expect(planAngularDev({ QUILLTAP_NG_DEV_URL: url })).toMatchObject({ kind: 'elsewhere' })
  })

  it.each([
    [{ QUILLTAP_UI: 'react' }],
    [{ QUILLTAP_UI: 'react', QUILLTAP_NG_DEV_URL: 'nonsense' }],
    // The server stops at start with the reason.
    [{ QUILLTAP_UI: 'vue' }],
    [{ QUILLTAP_NG_DEV_URL: 'nonsense' }],
    [{ NODE_ENV: 'production' }],
  ])('starts none for %p', (env) => {
    expect(planAngularDev(env)).toEqual({ kind: 'none' })
  })
})

describe('nodeProblem', () => {
  let dir: string
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-node-problem-'))
    fs.mkdirSync(path.join(dir, 'node_modules/@angular/cli'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'node_modules/@angular/cli/package.json'),
      JSON.stringify({ engines: { node: '^22.22.3 || ^24.15.0 || >=26.0.0' } }),
    )
  })
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it.each(['22.22.3', '24.15.0', '24.19.0', '27.1.0'])('has nothing against Node %s', (version) => {
    expect(nodeProblem(dir, version)).toBeNull()
  })

  it.each([
    ['24.13.1', '24.15.0', 'nvm use 24'],
    ['25.1.0', '26.0.0', 'nvm use 26'],
  ])('says what Node %s lacks: %s', (version, needed, cure) => {
    const problem = nodeProblem(dir, version)
    expect(problem).toContain(`This is Node ${version}`)
    expect(problem).toContain(`needs Node ${needed} or later`)
    expect(problem).toContain(cure)
    expect(problem).not.toContain('\n')
  })

  it('reads the installed CLI, and leaves a missing one to ng', () => {
    expect(nodeProblem(process.cwd(), '18.0.0')).toContain('This is Node 18.0.0')
    expect(nodeProblem(path.join(dir, 'nowhere'), '18.0.0')).toBeNull()
  })
})

describe('isAnswering', () => {
  it('tells a listening port from a closed one', async () => {
    const server = createServer((socket) => socket.end())
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
    expect(await isAnswering(url)).toBe(true)
    await new Promise<void>((resolve) => server.close(() => resolve()))
    expect(await isAnswering(url)).toBe(false)
  })
})

describe('startAngularDevServer', () => {
  let dir: string
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-dev-angular-'))
  })
  afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  function start(source: string, stopGraceMs?: number) {
    const script = path.join(dir, `ng-${Math.random().toString(36).slice(2)}.js`)
    fs.writeFileSync(script, source)
    const lines: string[] = []
    let heard: () => void = () => undefined
    const firstLine = new Promise<void>((resolve) => (heard = resolve))
    let ended: (how: string) => void = () => undefined
    const unexpected = new Promise<string>((resolve) => (ended = resolve))
    const onUnexpectedExit = jest.fn((how: string) => ended(how))
    const server = startAngularDevServer({
      cwd: dir,
      env: { ...process.env, PORT: '3000', ENCRYPTION_MASTER_PEPPER: 'made-up', QUILLTAP_DB_PASSPHRASE: 'made-up' },
      ngArgs: ['serve', '--port', '1'],
      script,
      stopGraceMs,
      onLine: (line) => {
        lines.push(line)
        heard()
      },
      onUnexpectedExit,
    })
    return { server, lines, firstLine, unexpected, onUnexpectedExit }
  }

  const alive = (pid: number | undefined): boolean => {
    try {
      process.kill(pid!, 0)
      return true
    } catch {
      return false
    }
  }

  it('passes the arguments but not PORT or a secret, hands on each line, and stops it without calling that unexpected', async () => {
    const { server, lines, firstLine, onUnexpectedExit } = start("console.log(process.argv.slice(2).join(' '), process.env.PORT, process.env.ENCRYPTION_MASTER_PEPPER, process.env.QUILLTAP_DB_PASSPHRASE); setInterval(() => {}, 1000)")
    await firstLine
    expect(lines).toEqual(['serve --port 1 undefined undefined undefined'])
    expect(alive(server.pid)).toBe(true)
    await Promise.all([server.stop(), server.stop()])
    expect(alive(server.pid)).toBe(false)
    expect(onUnexpectedExit).not.toHaveBeenCalled()
  })

  it('kills one that ignores SIGTERM', async () => {
    const { server, firstLine } = start("process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000)", 100)
    await firstLine
    await server.stop()
    expect(alive(server.pid)).toBe(false)
  })

  it('says how it ended when it exits by itself', async () => {
    const { server, unexpected } = start('process.exit(3)')
    expect(await unexpected).toBe('code 3')
    await server.stop()
  })
})
