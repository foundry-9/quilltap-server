/**
 * "Am I the job child?" and "do I have a channel to the parent?" have one
 * door: `lib/process/runtime.ts`.
 *
 * - Nothing in `lib/`, `server/`, `web/src/` or the root entry files
 *   outside `runtime.ts` reads `process.env.QUILLTAP_JOB_CHILD` (dotted or
 *   bracketed), writes a `QUILLTAP_JOB_CHILD:` key, or tests
 *   `typeof process.send`. Comments may name the variable.
 * - `runtime.ts` imports nothing, so the browser, the job child and the core
 *   layer can all load it.
 * - The predicates read the environment at each call, never at module load,
 *   because tests set the variable per case.
 *
 * `typeof window` is out of scope on purpose (refactor-4-17-layering.md §8
 * point 9). The other exception it named, the `NEXT_RUNTIME` guard in
 * `instrumentation.ts`, went with that file in the 5.0 port's V4.
 */

import {
  hasParentChannel,
  isJobChild,
  isJobChildWithParent,
  jobChildEnvironment,
  runtimeRole,
} from '@/lib/process/runtime'
import { defineFence } from '../../../helpers/fence'

defineFence({
  name: 'only runtime.ts asks whether this is the job child',
  door: 'lib/process/runtime.ts',
  // lib/, server/, web/src/ and the files at the repository root, less Jest's own.
  roots: ['.'],
  extensions: ['.ts', '.mts', '.js', '.mjs', '.cjs'],
  exclude: [/^(?!(?:lib|server|web\/src)\/)[^/]+\//, /^jest\./],
  sees: [
    'lib/process/runtime.ts',
    'lib/background-jobs/host/processor-host.ts',
    'lib/logger.ts',
    'server/main.ts',
    'web/src/main.ts',
    'vite.config.mts',
  ],
  find: [
    /process\.env(?:\?\.|\.)QUILLTAP_JOB_CHILD\b/,
    /process\.env(?:\?\.)?\[\s*['"`]QUILLTAP_JOB_CHILD['"`]\s*\]/,
    /(?<![\w$])['"]?QUILLTAP_JOB_CHILD['"]?\s*:/,
    /typeof\s+process(?:\?\.|\.)send\b/,
  ],
  allowed: { 'lib/process/runtime.ts': 'the door itself, which reads both' },
  catches: [
    "const child = process.env.QUILLTAP_JOB_CHILD === '1'",
    "const child = process.env['QUILLTAP_JOB_CHILD'] === '1'",
    "fork(entry, { env: { QUILLTAP_JOB_CHILD: '1' } })",
    "if (typeof process.send === 'function') report()",
  ],
  passes: ['if (isJobChild()) return', 'fork(entry, { env: jobChildEnvironment() })'],
})

defineFence({
  name: 'runtime.ts imports nothing',
  door: 'a module above it, so that the browser and the job child can load runtime.ts',
  roots: ['lib/process/runtime.ts'],
  sees: ['lib/process/runtime.ts'],
  find: [/^\s*import\b/m, /\brequire\s*\(/, /\bimport\s*\(/],
  catches: [
    "import { logger } from '../logger'",
    "const { logger } = require('../logger')",
    "const { logger } = await import('../logger')",
  ],
  passes: ["export const isJobChild = (): boolean => flag() === '1'"],
})

describe('runtime-role predicates', () => {
  const savedFlag = process.env.QUILLTAP_JOB_CHILD
  const savedSend = process.send

  function setFlag(value: string | undefined): void {
    if (value === undefined) delete process.env.QUILLTAP_JOB_CHILD
    else process.env.QUILLTAP_JOB_CHILD = value
  }

  function setSend(send: typeof process.send): void {
    process.send = send
  }

  afterEach(() => {
    setFlag(savedFlag)
    setSend(savedSend)
    delete (globalThis as { window?: unknown }).window
  })

  it('isJobChild reads the variable at each call', () => {
    setFlag(undefined)
    expect(isJobChild()).toBe(false)
    setFlag('1')
    expect(isJobChild()).toBe(true)
    setFlag(undefined)
    expect(isJobChild()).toBe(false)
  })

  it("isJobChild is true only for exactly '1'", () => {
    for (const value of ['', '0', 'true', 'yes', ' 1', '1 ']) {
      setFlag(value)
      expect(isJobChild()).toBe(false)
    }
  })

  it('hasParentChannel reads process.send at each call', () => {
    setSend(undefined)
    expect(hasParentChannel()).toBe(false)
    setSend((() => true) as typeof process.send)
    expect(hasParentChannel()).toBe(true)
    setSend(undefined)
    expect(hasParentChannel()).toBe(false)
  })

  it('isJobChildWithParent needs both the variable and the channel, each read at the call', () => {
    const send = (() => true) as typeof process.send
    setFlag('1')
    setSend(undefined)
    expect(isJobChildWithParent()).toBe(false)
    setSend(send)
    expect(isJobChildWithParent()).toBe(true)
    setFlag(undefined)
    expect(isJobChildWithParent()).toBe(false)
  })

  it('runtimeRole follows the variable, and a window makes it the browser', () => {
    setFlag(undefined)
    expect(runtimeRole()).toBe('server')
    setFlag('1')
    expect(runtimeRole()).toBe('job-child')
    ;(globalThis as { window?: unknown }).window = {}
    expect(runtimeRole()).toBe('browser')
  })

  it('jobChildEnvironment marks a fork as the job child, with a fresh object each call', () => {
    const env = jobChildEnvironment()
    expect(env).toEqual({ QUILLTAP_JOB_CHILD: '1' })
    env.EXTRA = 'changed'
    expect(jobChildEnvironment()).toEqual({ QUILLTAP_JOB_CHILD: '1' })

    setFlag(undefined)
    const saved = { ...process.env }
    Object.assign(process.env, jobChildEnvironment())
    expect(isJobChild()).toBe(true)
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
  })
})
