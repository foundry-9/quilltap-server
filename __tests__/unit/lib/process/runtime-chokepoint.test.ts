/**
 * "Am I the job child?" and "do I have a channel to the parent?" have one
 * door: `lib/process/runtime.ts`.
 *
 * - Nothing in `lib/`, `app/`, `components/`, `hooks/` or the root entry files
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
import { listSourceFiles, readSourceFiles, stripComments } from '../../../helpers/source-tree'

const RUNTIME_MODULE = 'lib/process/runtime.ts'
const SCAN_ROOTS = ['lib', 'app', 'server', 'components', 'hooks']
const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs', '.cjs']

/** The source files at the repository root (`next.config.js`, `eslint.config.mjs`, …), less Jest's own. */
function rootEntryFiles(): string[] {
  return listSourceFiles({ roots: ['.'], extensions: EXTENSIONS }).filter(
    (rel) => !rel.includes('/') && !rel.startsWith('jest.'),
  )
}

const FORBIDDEN: Array<{ what: string; pattern: RegExp }> = [
  { what: 'reads process.env.QUILLTAP_JOB_CHILD', pattern: /process\.env(?:\?\.|\.)QUILLTAP_JOB_CHILD\b/g },
  { what: "reads process.env['QUILLTAP_JOB_CHILD']", pattern: /process\.env(?:\?\.)?\[\s*['"`]QUILLTAP_JOB_CHILD['"`]\s*\]/g },
  { what: 'writes a QUILLTAP_JOB_CHILD: key', pattern: /(?<![\w$])['"]?QUILLTAP_JOB_CHILD['"]?\s*:/g },
  { what: 'tests typeof process.send', pattern: /typeof\s+process(?:\?\.|\.)send\b/g },
]

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length
}

describe('runtime-role chokepoint', () => {
  const files = readSourceFiles({
    roots: [...SCAN_ROOTS, ...rootEntryFiles()],
    extensions: EXTENSIONS,
  })

  it('scans the tree, the root entry files included (the scan is not empty)', () => {
    const scanned = files.map((f) => f.rel)
    expect(scanned).toEqual(
      expect.arrayContaining([
        RUNTIME_MODULE,
        'lib/background-jobs/host/processor-host.ts',
        'lib/logger.ts',
        'next.config.js',
        'server/main.ts',
      ]),
    )
  })

  it('reads the job-child variable and the parent channel only in runtime.ts', () => {
    const offenders: string[] = []
    for (const { rel, text } of files) {
      if (rel === RUNTIME_MODULE) continue
      const code = stripComments(text)
      for (const { what, pattern } of FORBIDDEN) {
        for (const match of code.matchAll(pattern)) {
          offenders.push(`${rel}:${lineOf(code, match.index ?? 0)} ${what}; use lib/process/runtime.ts`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('runtime.ts imports nothing', () => {
    const runtime = files.find((f) => f.rel === RUNTIME_MODULE)
    expect(runtime).toBeDefined()
    const code = stripComments(runtime!.text)
    expect(code).not.toMatch(/^\s*import\b/m)
    expect(code).not.toMatch(/\brequire\s*\(/)
    expect(code).not.toMatch(/\bimport\s*\(/)
  })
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
