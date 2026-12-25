/**
 * The files whose change restarts `npm run dev` (server/dev-restart.ts;
 * docs/developer/features/v5-0-server.md §5.7, the contract's point 4).
 *
 * A file `server/main.ts` imports statically is evaluated once per process and
 * never again, so a change to it can reach the process only through a
 * restart: every such file under `server/` must be in the list. The list holds
 * nothing under `lib/` (a save there is served by the next request) and
 * nothing that does not exist.
 */

import fs from 'fs'
import path from 'path'

import ts from 'typescript'

import { DEV_RESTART_FILES, FAILED_RESTART_WINDOW_MS, decideOnServerExit } from '@/server/dev-restart'

const ROOT = process.cwd()

/** The `server/` files a file imports statically at run time (type-only imports left out), by repo-relative path. */
function staticServerImports(rel: string): string[] {
  const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
  const sf = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true)
  const out: string[] = []
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue
    const clause = st.importClause
    if (clause?.isTypeOnly) continue
    if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings) && !clause.name &&
        clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((e) => e.isTypeOnly)) continue
    const spec = st.moduleSpecifier.text
    let target: string | null = null
    if (spec.startsWith('.')) target = path.posix.join(path.posix.dirname(rel), spec)
    else if (spec.startsWith('@/server/')) target = spec.slice(2)
    if (!target || !target.startsWith('server/')) continue
    for (const candidate of [`${target}.ts`, `${target}/index.ts`, target]) {
      if (fs.existsSync(path.join(ROOT, candidate)) && fs.statSync(path.join(ROOT, candidate)).isFile()) {
        out.push(candidate)
        break
      }
    }
  }
  return out
}

/** `server/main.ts` and every `server/` file reachable from it through static imports. */
function mainClosure(): Set<string> {
  const seen = new Set<string>()
  const queue = ['server/main.ts']
  while (queue.length > 0) {
    const rel = queue.pop()!
    if (seen.has(rel)) continue
    seen.add(rel)
    queue.push(...staticServerImports(rel))
  }
  return seen
}

describe('DEV_RESTART_FILES', () => {
  it('names the four files the contract names', () => {
    expect(DEV_RESTART_FILES).toEqual(
      expect.arrayContaining(['server/main.ts', 'server/dev.mts', 'vite.config.mts', 'server/externals.json']),
    )
  })

  it('lists every server/ file server/main.ts holds for the life of the process', () => {
    const missing = [...mainClosure()].filter((rel) => !DEV_RESTART_FILES.includes(rel))
    expect(missing).toEqual([])
  })

  it('lists files that exist, none under lib/, none twice', () => {
    expect(DEV_RESTART_FILES.filter((rel) => !fs.existsSync(path.join(ROOT, rel)))).toEqual([])
    expect(DEV_RESTART_FILES.filter((rel) => rel.startsWith('lib/'))).toEqual([])
    expect(new Set(DEV_RESTART_FILES).size).toBe(DEV_RESTART_FILES.length)
  })

  it('does not hold server/app.ts or the router, which a request reloads', () => {
    expect(mainClosure().has('server/app.ts')).toBe(false)
    expect(DEV_RESTART_FILES).not.toContain('server/app.ts')
    expect(DEV_RESTART_FILES).not.toContain('server/http/router.ts')
  })

  it('is what the supervisor watches', () => {
    const supervisor = fs.readFileSync(path.join(ROOT, 'server', 'dev-supervisor.ts'), 'utf8')
    expect(supervisor).toMatch(/import \{ DEV_RESTART_FILES, decideOnServerExit \} from '\.\/dev-restart';/)
    expect(supervisor).toMatch(/spawn\(process\.execPath, \[DEV_ENTRY\]/)
  })
})

describe('decideOnServerExit (the supervisor on a server exit)', () => {
  const base = { stopping: false, restarting: false, exitCode: 0, restartedAt: 0, startedAt: 1_000, now: 2_000 }

  it('stops, and starts no new server, when asked to stop while a restart is draining the old one', () => {
    expect(decideOnServerExit({ ...base, stopping: true, restarting: true })).toBe('exit')
    expect(decideOnServerExit({ ...base, stopping: true, restarting: true, exitCode: 1, restartedAt: 1_000 })).toBe('exit')
  })

  it('starts the server again after a restart it asked for', () => {
    expect(decideOnServerExit({ ...base, restarting: true })).toBe('start-again')
  })

  it('waits for the next change when a restarted server fails at once', () => {
    expect(decideOnServerExit({ ...base, exitCode: 1, restartedAt: 1_000, startedAt: 1_000, now: 1_000 + FAILED_RESTART_WINDOW_MS - 1 })).toBe('wait-for-change')
  })

  it('exits with the server otherwise', () => {
    expect(decideOnServerExit(base)).toBe('exit')
    expect(decideOnServerExit({ ...base, exitCode: 1 })).toBe('exit')
    expect(decideOnServerExit({ ...base, exitCode: 1, restartedAt: 1_000, startedAt: 1_000, now: 1_000 + FAILED_RESTART_WINDOW_MS })).toBe('exit')
  })
})

describe('server/dev-supervisor.ts', () => {
  const supervisor = fs.readFileSync(path.join(ROOT, 'server', 'dev-supervisor.ts'), 'utf8')

  it('decides on a server exit only through decideOnServerExit', () => {
    expect(supervisor).toMatch(/decideOnServerExit\(\{ stopping, restarting,/)
  })

  it('stops the server on SIGINT, SIGTERM and SIGHUP', () => {
    expect(supervisor).toMatch(/process\.on\('SIGINT'/)
    expect(supervisor).toMatch(/process\.on\('SIGTERM'/)
    expect(supervisor).toMatch(/process\.on\('SIGHUP', \(\) => passOn\('SIGTERM'\)\)/)
  })

  it('reads the env files once: the loader answers with them only the first time', () => {
    const startAngular = supervisor.slice(supervisor.indexOf('async function startAngular('), supervisor.indexOf('function finish('))
    expect([...startAngular.matchAll(/serverEnvironment\(\)/g)]).toHaveLength(1)
    expect(startAngular).toMatch(/quilltapDevUrl\(environment\.PORT\)/)
  })

  it('starts the Angular dev server once, outside the restart, and exits only through the door that stops it', () => {
    expect([...supervisor.matchAll(/startAngularDevServer\(/g)]).toHaveLength(1)
    const startServer = supervisor.slice(supervisor.indexOf('function startServer('), supervisor.indexOf('function restartFor('))
    expect(startServer).not.toMatch(/startAngular/)
    expect([...supervisor.matchAll(/process\.exit\(/g)]).toHaveLength(1)
    expect(supervisor).toMatch(/angular\?\.stop\(\)[^;]*\.then\(\(\) => process\.exit\(code\)\)/)
  })
})
