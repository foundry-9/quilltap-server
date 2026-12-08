/**
 * @jest-environment node
 *
 * The error-message codemod (refactor-4-17-shared-utilities.md §5.3), which
 * Phases 12a–12e run a batch of directories at a time.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runErrorMessageCodemod, transformErrorMessages } from '../../../scripts/codemods/error-message'

const IMPORT_BOTH = "import { getErrorMessage, toError } from '@/lib/error-utils'"

describe('transformErrorMessages', () => {
  it('rewrites the String form', () => {
    const before = [
      "import { logger } from '@/lib/logger'",
      '',
      'try { run() } catch (e) {',
      "  logger.warn('failed', { error: e instanceof Error ? e.message : String(e) })",
      '}',
      '',
    ].join('\n')
    const result = transformErrorMessages(before)
    expect(result.text).toBe(
      [
        "import { logger } from '@/lib/logger'",
        "import { getErrorMessage } from '@/lib/error-utils'",
        '',
        'try { run() } catch (e) {',
        "  logger.warn('failed', { error: getErrorMessage(e) })",
        '}',
        '',
      ].join('\n'),
    )
    expect(result.rewrites).toEqual({ string: 1, literal: 0, logger: 0 })
    expect(result.imported).toEqual(['getErrorMessage'])
  })

  it('rewrites the literal form, keeping the literal as the fallback', () => {
    const before = [
      "import { logger } from '@/lib/logger';",
      "const a = err instanceof Error ? err.message : 'Failed to save';",
      'const b = err instanceof Error ? err.message : "Could not load";',
      "const c = err instanceof Error ? err.message : 'Unknown error';",
    ].join('\n')
    const result = transformErrorMessages(before)
    expect(result.text).toBe(
      [
        "import { logger } from '@/lib/logger';",
        "import { getErrorMessage } from '@/lib/error-utils';",
        "const a = getErrorMessage(err, 'Failed to save');",
        'const b = getErrorMessage(err, "Could not load");',
        'const c = getErrorMessage(err);',
      ].join('\n'),
    )
    expect(result.rewrites).toEqual({ string: 0, literal: 3, logger: 0 })
  })

  it('rewrites the logger form to toError', () => {
    const before = [
      "import { logger } from '@/lib/logger'",
      "logger.error('boom', { id }, error instanceof Error ? error : undefined)",
    ].join('\n')
    const result = transformErrorMessages(before)
    expect(result.text).toBe(
      [
        "import { logger } from '@/lib/logger'",
        "import { toError } from '@/lib/error-utils'",
        "logger.error('boom', { id }, toError(error))",
      ].join('\n'),
    )
    expect(result.rewrites).toEqual({ string: 0, literal: 0, logger: 1 })
    expect(result.imported).toEqual(['toError'])
  })

  it('rewrites a form split across lines, and a property chain', () => {
    const before = [
      "import { logger } from '@/lib/logger'",
      'const m =',
      '  result.error instanceof Error',
      '    ? result.error.message',
      '    : String(result.error)',
      "logger.error('x', {}, this.last instanceof Error ? this.last : undefined)",
    ].join('\n')
    const result = transformErrorMessages(before)
    expect(result.text).toBe(
      [
        "import { logger } from '@/lib/logger'",
        IMPORT_BOTH,
        'const m =',
        '  getErrorMessage(result.error)',
        "logger.error('x', {}, toError(this.last))",
      ].join('\n'),
    )
  })

  it('adds only the names it used, to an existing error-utils import', () => {
    const before = [
      "import { getErrorMessage } from '@/lib/error-utils'",
      "import { logger } from '@/lib/logger'",
      "const a = getErrorMessage(e, 'x')",
      "logger.error('x', {}, e instanceof Error ? e : undefined)",
    ].join('\n')
    expect(transformErrorMessages(before).text).toBe(
      [
        "import { getErrorMessage, toError } from '@/lib/error-utils'",
        "import { logger } from '@/lib/logger'",
        "const a = getErrorMessage(e, 'x')",
        "logger.error('x', {}, toError(e))",
      ].join('\n'),
    )
  })

  it('adds no import for a name already imported', () => {
    const before = [
      "import { getErrorMessage, toError } from '@/lib/error-utils'",
      'const a = e instanceof Error ? e.message : String(e)',
    ].join('\n')
    const result = transformErrorMessages(before)
    expect(result.text).toBe([IMPORT_BOTH, 'const a = getErrorMessage(e)'].join('\n'))
    expect(result.imported).toEqual([])
  })

  it('puts a new import after the directives of a file with no imports', () => {
    const before = ["'use client'", '', 'export const f = (e: unknown) => e instanceof Error ? e.message : String(e)', ''].join('\n')
    expect(transformErrorMessages(before, 'f.tsx').text).toBe(
      [
        "'use client'",
        '',
        "import { getErrorMessage } from '@/lib/error-utils';",
        '',
        'export const f = (e: unknown) => getErrorMessage(e)',
        '',
      ].join('\n'),
    )
  })

  it('skips a file that defines its own getErrorMessage', () => {
    const before = [
      'function getErrorMessage(e: unknown) { return String(e) }',
      'const a = e instanceof Error ? e.message : String(e)',
    ].join('\n')
    const result = transformErrorMessages(before)
    expect(result).toMatchObject({ text: before, changed: false, skipped: 'defines-getErrorMessage' })
  })

  it('leaves the logger form alone in a file that defines its own toError', () => {
    const before = [
      'const toError = (e: unknown) => new Error(String(e))',
      "logger.error('x', {}, e instanceof Error ? e : undefined)",
    ].join('\n')
    const result = transformErrorMessages(before)
    expect(result.changed).toBe(false)
    expect(result.leftForHand).toHaveLength(1)
  })

  it('leaves an already-converted file unchanged', () => {
    const before = [
      IMPORT_BOTH,
      "import { logger } from '@/lib/logger'",
      "logger.error('x', { error: getErrorMessage(e) }, toError(e))",
      'if (e instanceof Error) throw e',
    ].join('\n')
    expect(transformErrorMessages(before)).toMatchObject({ text: before, changed: false, imported: [] })
  })

  it('reports, and leaves, any other instanceof Error conditional', () => {
    const before = [
      'const a = e instanceof Error ? e.message : JSON.stringify(e)',
      'const b = e instanceof Error ? e : new Error(String(e))',
      'const c = getThing() instanceof Error ? getThing().message : String(getThing())',
      'const d = e instanceof Error ? e.message : `failed ${id}`',
    ].join('\n')
    const result = transformErrorMessages(before)
    expect(result.changed).toBe(false)
    expect(result.leftForHand.map((l) => l.line)).toEqual([1, 2, 3, 4])
  })
})

describe('runErrorMessageCodemod', () => {
  let dir: string

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'error-message-codemod-'))
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  function write(rel: string, text: string): string {
    const abs = path.join(dir, rel)
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, text)
    return abs
  }

  const COPY = 'export const m = (e: unknown) => e instanceof Error ? e.message : String(e)\n'
  const DONE = "import { getErrorMessage } from '@/lib/error-utils';\n\nexport const m = (e: unknown) => getErrorMessage(e)\n"

  it('rewrites a batch of directories and files, leaving tests, mocks and other directories', () => {
    const inA = write('a/one.ts', COPY)
    const inB = write('b/deep/two.tsx', COPY)
    const single = write('single.ts', COPY)
    const outside = write('c/three.ts', COPY)
    const test = write('a/one.test.ts', COPY)
    const underTests = write('a/__tests__/x.ts', COPY)
    const mock = write('a/__mocks__/y.ts', COPY)

    const result = runErrorMessageCodemod([path.join(dir, 'a'), path.join(dir, 'b'), single])

    expect(result.changed).toEqual([inA, inB, single].sort())
    expect(result.rewrites).toEqual({ string: 3, literal: 0, logger: 0 })
    for (const file of [inA, inB, single]) expect(fs.readFileSync(file, 'utf8')).toBe(DONE)
    for (const file of [outside, test, underTests, mock]) expect(fs.readFileSync(file, 'utf8')).toBe(COPY)
  })

  it('writes nothing on a dry run, and a second run changes nothing', () => {
    const file = write('a/one.ts', COPY)
    expect(runErrorMessageCodemod([dir], { dryRun: true }).changed).toEqual([file])
    expect(fs.readFileSync(file, 'utf8')).toBe(COPY)

    runErrorMessageCodemod([dir])
    const again = runErrorMessageCodemod([dir])
    expect(again.changed).toEqual([])
    expect(fs.readFileSync(file, 'utf8')).toBe(DONE)
  })

  it('reports a file it skips', () => {
    const own = write('own.ts', `export function getErrorMessage(e: unknown) { return String(e) }\n${COPY}`)
    const result = runErrorMessageCodemod([dir])
    expect(result.skipped).toEqual([own])
    expect(result.changed).toEqual([])
  })
})
