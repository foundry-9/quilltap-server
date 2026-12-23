/**
 * A child process the server starts gets its environment from
 * `childProcessEnv` (`lib/process/child-env.ts`), never by inheriting
 * `process.env` whole.
 *
 * - Every module in `lib/`, `app/` and `server/` that imports
 *   `child_process` or `node-pty` must call `childProcessEnv(` at least as
 *   often as it starts a process, and must not spread `process.env`.
 * - Two exceptions start a process that is the server's own: the background-job
 *   child (`processor-host.ts`), which opens the databases, and the development
 *   server that `npm run dev`'s supervisor (`server/dev-supervisor.ts`) starts,
 *   which is the server. Each gets the full environment on purpose.
 * - A module the npm CLI also runs (through the generated core bundle) cannot
 *   import this door, so it takes the environment as an argument. Each such
 *   module names its server caller, which must call `childProcessEnv(`.
 * - The Angular dev server's starter (`server/dev-angular.ts`) runs in that
 *   supervisor, which may not load the logger, so it calls the pure function
 *   under the door, `withoutWithheldEnv(`, instead.
 * - The door itself drops the withheld variables, including when a caller
 *   tries to hand one on.
 */

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  l.child.mockReturnValue(l)
  return { logger: l }
})

import { childProcessEnv, CHILD_ENV_WITHHELD_KEYS } from '@/lib/process/child-env'
import { readSourceFiles, stripComments } from '../../../helpers/source-tree'

const SCAN_ROOTS = ['lib', 'app', 'server']

/** Full environment on purpose: the job child opens the databases; the supervisor starts the server itself. */
const EXEMPT = new Set(['lib/background-jobs/host/processor-host.ts', 'server/dev-supervisor.ts'])

/**
 * Takes the environment as an argument (it is in the CLI's core bundle, which
 * may not import the logger `childProcessEnv` uses), mapped to the server
 * module that hands it `childProcessEnv()`.
 */
const ENV_INJECTED = new Map([
  ['lib/database/backends/sqlite/instance-lock-core.ts', 'lib/database/backends/sqlite/instance-lock.ts'],
])

/** Cannot load the logger, so it takes the withheld variables out with `withoutWithheldEnv(` itself. */
const PURE_DOOR = new Set(['server/dev-angular.ts'])

const PROCESS_IMPORT =
  /from\s+['"](node:)?child_process['"]|require\(\s*['"](node:)?child_process['"]\s*\)|import\(\s*['"](node:)?child_process['"]\s*\)|from\s+['"]node-pty['"]|import\(\s*['"]node-pty['"]\s*\)|require\(\s*['"]node-pty['"]\s*\)/
/** A call that starts a process. `promisify(execFile)` is not a call. */
const PROCESS_CALL =
  /(?<![.\w])(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork|ptySpawn|execAsync|execFileAsync)\s*\(/g
const ENV_SPREAD = /\.\.\.\s*process\.env\b/

/** Comments are stripped, so a mention in prose is not a call. */
function sourceFiles() {
  return readSourceFiles({
    roots: SCAN_ROOTS,
    extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs'],
    includeTests: true,
    exclude: [/(^|\/)(dist|build|__tests__)\//, /\.test\.tsx?$/],
  }).map(({ rel, text }) => ({ rel, text: stripComments(text) }))
}

describe('child process environment chokepoint', () => {
  const starters = sourceFiles()
    .filter(({ text }) => PROCESS_IMPORT.test(text))

  it('finds the modules that start processes (the scan is not empty)', () => {
    expect(starters.map((s) => s.rel)).toEqual(expect.arrayContaining(['lib/terminal/pty-manager.ts']))
  })

  it('every module that starts a process builds its environment with childProcessEnv', () => {
    const offenders: string[] = []
    for (const { rel, text } of starters) {
      if (EXEMPT.has(rel) || ENV_INJECTED.has(rel)) continue
      // A method named `spawn` (the PTY manager's own) is a declaration, not a call.
      const calls = (text.match(PROCESS_CALL) ?? []).length - (text.match(/\basync\s+spawn\s*\(/g) ?? []).length
      const door = PURE_DOOR.has(rel) ? /\bwithoutWithheldEnv\s*\(/g : /\bchildProcessEnv\s*\(/g
      const doors = (text.match(door) ?? []).length
      if (calls > 0 && doors < calls) offenders.push(`${rel}: ${calls} process start(s), ${doors} childProcessEnv() call(s)`)
      if (ENV_SPREAD.test(text)) offenders.push(`${rel}: spreads process.env`)
    }
    expect(offenders).toEqual([])
  })

  it('a module that takes its environment as an argument starts processes only with it, and its server caller builds it with childProcessEnv', () => {
    const files = new Map(sourceFiles().map(({ rel, text }) => [rel, text]))
    for (const [rel, caller] of ENV_INJECTED) {
      const text = files.get(rel)
      expect(text).toBeDefined()
      expect(starters.map((s) => s.rel)).toContain(rel)
      expect(ENV_SPREAD.test(text!)).toBe(false)
      // Every process start passes the argument through: `{ ...options, env }`.
      const calls = (text!.match(PROCESS_CALL) ?? []).length
      expect((text!.match(/\{\s*\.\.\.options,\s*env\s*\}/g) ?? []).length).toBe(calls)
      expect(files.get(caller)).toMatch(/\bchildProcessEnv\s*\(/)
    }
  })

  it('the exemption list holds only modules that still start processes', () => {
    for (const rel of EXEMPT) {
      expect(starters.map((s) => s.rel)).toContain(rel)
    }
  })
})

describe('childProcessEnv', () => {
  const saved = { ...process.env }
  afterEach(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
    Object.assign(process.env, saved)
  })

  it('drops the withheld variables and keeps the rest', () => {
    process.env.ENCRYPTION_MASTER_PEPPER = 'pepper-value'
    process.env.QUILLTAP_DB_PASSPHRASE = 'passphrase-value'
    process.env.QT_CHILD_ENV_PROBE = 'kept'
    const env = childProcessEnv({ EXTRA: 'added' })
    for (const key of CHILD_ENV_WITHHELD_KEYS) expect(env).not.toHaveProperty(key)
    expect(env.QT_CHILD_ENV_PROBE).toBe('kept')
    expect(env.EXTRA).toBe('added')
    expect(env.PATH).toBe(process.env.PATH)
    // The server's own environment is untouched.
    expect(process.env.ENCRYPTION_MASTER_PEPPER).toBe('pepper-value')
  })

  it('drops a withheld variable a caller tries to add', () => {
    const env = childProcessEnv({ ENCRYPTION_MASTER_PEPPER: 'handed-on' })
    expect(env).not.toHaveProperty('ENCRYPTION_MASTER_PEPPER')
  })
})
