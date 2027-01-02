/**
 * A child process the server starts gets its environment from
 * `childProcessEnv` (`lib/process/child-env.ts`), never by inheriting
 * `process.env` whole.
 *
 * - A module in `lib/` or `server/` that imports `child_process` or `node-pty`
 *   takes an environment from the door as often as it starts a process, and does
 *   not spread `process.env`.
 * - Two exceptions start a process that is the server's own: the background-job
 *   child (`processor-host.ts`), which opens the databases, and the development
 *   server that `npm run dev`'s supervisor (`server/dev-supervisor.ts`) starts,
 *   which is the server. Each gets the full environment on purpose.
 * - A module that cannot import the door (the development supervisor's, which may
 *   not load the logger, and one that the CLI's theme engine bundle carries) calls
 *   the pure function under it, `withoutWithheldEnv`. Each is named below.
 * - The instance lock's process probe is in the CLI's core bundle, which cannot
 *   import the door, so it takes the environment as an argument. It hands on what
 *   it was given, and each caller in the server gives it one from the door.
 * - The door itself drops the withheld variables, including when a caller
 *   tries to hand one on.
 */

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  l.child.mockReturnValue(l)
  return { logger: l }
})

import { childProcessEnv, CHILD_ENV_WITHHELD_KEYS } from '@/lib/process/child-env'
import { defineFence, enclosingFunction, hitAt, type FenceFile, type Hit } from '../../../helpers/fence'

const DOOR = 'childProcessEnv() (lib/process/child-env.ts) as the `env` of the process'
const LOCK_CORE = 'lib/database/backends/sqlite/instance-lock-core.ts'

const PROCESS_IMPORT =
  /from\s+['"](node:)?child_process['"]|require\(\s*['"](node:)?child_process['"]\s*\)|import\(\s*['"](node:)?child_process['"]\s*\)|from\s+['"]node-pty['"]|import\(\s*['"]node-pty['"]\s*\)|require\(\s*['"]node-pty['"]\s*\)/
/**
 * A call that starts a process. `promisify(execFile)` is not a call, and a method
 * named `spawn` (the PTY manager's own) is a declaration.
 */
const PROCESS_CALL =
  /(?<![.\w])(?<!\basync\s+)(?:spawn|spawnSync|exec|execSync|execFile|execFileSync|fork|ptySpawn|execAsync|execFileAsync)\s*\(/g
const FROM_THE_DOOR = /\b(?:childProcessEnv|withoutWithheldEnv)\s*\(/g
/** A pair of parentheses inside an argument, with one more pair in it. */
const NESTED = '\\((?:[^()]|\\([^()]*\\))*\\)'
const ENV_SPREAD = /\.\.\.\s*process\.env\b/g

/** The process starts a module has beyond its environments from the door, and each `...process.env`. */
function wholeEnvironments(file: FenceFile): Hit[] {
  if (!PROCESS_IMPORT.test(file.code)) return []
  const starts = [...file.code.matchAll(PROCESS_CALL)]
  const doors = file.code.match(FROM_THE_DOOR)?.length ?? 0
  return [...starts.slice(doors), ...file.code.matchAll(ENV_SPREAD)]
    .map((match) => ({ ...hitAt(file, match.index, 100), within: enclosingFunction(file, match.index) }))
}

const TREE = { roots: ['lib', 'server'], extensions: ['.ts', '.tsx', '.js', '.mjs', '.cjs'] } as const
const IMPORT = "import { execFileSync, spawn } from 'node:child_process'\n"

defineFence({
  ...TREE,
  name: 'a process started with the whole environment of the server',
  door: DOOR,
  sees: ['lib/terminal/pty-manager.ts', 'lib/backup/backup-service.ts', 'server/dev-angular.ts'],
  find: wholeEnvironments,
  allowed: {
    'lib/background-jobs/host/processor-host.ts': { reason: 'the job child opens the databases', matches: 2 },
    'server/dev-supervisor.ts': { reason: 'the process it starts is the server itself', matches: 5 },
    [LOCK_CORE]: { reason: 'takes the environment as an argument, which the next two fences hold', matches: 2 },
  },
  catches: [
    `${IMPORT}spawn('zip', args)`,
    `${IMPORT}spawn('zip', args, { env: { ...process.env } })`,
    `${IMPORT}execFileSync('ps', args, { env: childProcessEnv() })\nspawn('zip', args)`,
    `${IMPORT}spawn('zip', args, { env: childProcessEnv({ ...process.env }) })`,
  ],
  passes: [
    `${IMPORT}spawn('zip', args, { env: childProcessEnv() })`,
    `${IMPORT}const run = promisify(execFile)`,
    'const copy = { ...process.env }',
  ],
})

defineFence({
  name: "the instance lock's probe with an environment of its own",
  door: '`{ ...options, env }`, with the environment that the caller gave',
  roots: [LOCK_CORE],
  sees: [LOCK_CORE],
  // The options are the last argument of the call itself: its parentheses are counted.
  find: new RegExp(`(?<![.\\w])(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\\s*\\((?!(?:[^()]|${NESTED})*\\{\\s*\\.\\.\\.options,\\s*env\\s*\\}\\s*\\))`),
  catches: [
    "execFileSync('ps', ['-p', pid], options);",
    "execFileSync('ps', ['-p', pid], { ...options, env: process.env });",
    "const out = mac ? execFileSync('ps', ['-p', String(pid)], options) : execFileSync('tasklist', args, { ...options, env });",
  ],
  passes: ["execFileSync('ps', ['-p', String(pid)], { ...options, env }).trim();"],
})

defineFence({
  ...TREE,
  name: "the instance lock's probe asked with the whole environment",
  door: '`env: childProcessEnv()`',
  sees: ['lib/database/backends/sqlite/instance-lock.ts', 'lib/files/staged-swap.ts'],
  // Whatever the first argument is. The function's own declaration is no call.
  find: new RegExp(`(?<!\\bfunction\\s+)\\b(?:pid|corePid)LooksLikeNode\\((?:[^(),]|${NESTED})+,(?!\\s*\\{\\s*env:\\s*(?:childProcessEnv|withoutWithheldEnv)\\()`),
  catches: [
    'const node = pidLooksLikeNode(pid, { env: process.env })',
    'const node = corePidLooksLikeNode(lock.pid, { log })',
    'const node = corePidLooksLikeNode(Number(pidOf(lock, 0)), { env: process.env })',
  ],
  passes: ['const node = corePidLooksLikeNode(pid, { env: childProcessEnv(), log })', 'const node = pidLooksLikeNode(pid)'],
})

defineFence({
  ...TREE,
  name: 'the pure function under the door, called past it',
  door: DOOR,
  sees: ['lib/process/child-env.ts', 'lib/process/withheld-env.ts', 'server/dev-angular.ts'],
  find: /\bwithoutWithheldEnv\s*\(/,
  allowed: {
    'lib/process/withheld-env.ts': { reason: 'where the function is written', matches: 1 },
    'lib/process/child-env.ts': { reason: 'the door itself, which adds the log line', matches: 1 },
    'lib/files/staged-swap.ts': { reason: "carried by the CLI's theme engine bundle, so it imports little", matches: 1 },
    'server/dev-angular.ts': { reason: "runs in the development supervisor, which may not load the logger", matches: 1 },
  },
  catches: ["spawn('zip', args, { env: withoutWithheldEnv(process.env) })"],
  passes: ["spawn('zip', args, { env: childProcessEnv() })", "export { withoutWithheldEnv } from '@/lib/process/withheld-env'"],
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
