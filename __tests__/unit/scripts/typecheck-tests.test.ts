/**
 * #525: scripts/typecheck-tests.mjs compares the type errors of the tests and
 * scripts with a baseline that may only shrink. Most cases feed its parser and
 * comparer canned `tsc --pretty false` output; the last ones type-check a small
 * project of their own.
 *
 * The script is an ES module that reads import.meta.url, so it is loaded in a
 * plain Node child, the way npm runs it, rather than through Jest's transform.
 */
import { spawnSync } from 'child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join, resolve } from 'path'
import { pathToFileURL } from 'url'

const REPO_ROOT = resolve(__dirname, '../../..')
const SCRIPT_URL = pathToFileURL(join(REPO_ROOT, 'scripts/typecheck-tests.mjs')).href

type Counts = Record<string, Record<string, number>>

interface Outcome {
  exitCode: number
  lines: string[]
  write: string | null
}

/** Call one of the script's functions with one argument, in a child. */
function call(name: 'evaluate' | 'checkProject', argument: unknown): unknown {
  const program = `
    import { ${name} } from ${JSON.stringify(SCRIPT_URL)}
    let input = ''
    for await (const chunk of process.stdin) input += chunk
    process.stdout.write(JSON.stringify(${name}(JSON.parse(input))))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
    cwd: REPO_ROOT,
    input: JSON.stringify(argument),
    encoding: 'utf8',
  })
  if (result.status !== 0) throw new Error(`child failed: ${result.stderr}`)
  return JSON.parse(result.stdout)
}

function evaluate(tscOutput: string, baseline: Counts, update = false): Outcome {
  return call('evaluate', { tscOutput, baseline, update, root: REPO_ROOT }) as Outcome
}

const A = '__tests__/unit/a.test.ts'
const B = 'scripts/b.ts'

const ONE_A = `${A}(3,7): error TS2554: Expected 2 arguments, but got 3.`
const TWO_A = [
  ONE_A,
  `${A}(9,1): error TS2554: Expected 1 arguments, but got 0.`,
].join('\n')
const MULTILINE_B = [
  `${B}(4,2): error TS2322: Type '{ a: string; }' is not assignable to type 'Thing'.`,
  `  Property 'b' is missing in type '{ a: string; }' but required in type 'Thing'.`,
].join('\n')

const BASELINE: Counts = { [A]: { TS2554: 1 }, [B]: { TS2322: 1 } }

describe('typecheck-tests baseline', () => {
  it('passes when the counts equal the baseline, continuation lines included', () => {
    const outcome = evaluate(`${ONE_A}\n${MULTILINE_B}\n`, BASELINE)
    expect(outcome.exitCode).toBe(0)
    expect(outcome.write).toBeNull()
    expect(outcome.lines.join('\n')).toContain('2 errors in 2 files, equal to the baseline')
  })

  it('fails on a rise, printing the counts and every diagnostic of that code in that file', () => {
    const outcome = evaluate(`${TWO_A}\n${MULTILINE_B}\n`, BASELINE)
    const text = outcome.lines.join('\n')
    expect(outcome.exitCode).toBe(1)
    expect(text).toContain(`${A} TS2554: baseline 1, now 2`)
    expect(text).toContain('a.test.ts(3,7): error TS2554')
    expect(text).toContain('a.test.ts(9,1): error TS2554')
    expect(text).toContain('Fix the new error. The baseline only shrinks.')
    expect(text).not.toContain('--update')
  })

  it('counts a new file or a new code as a rise', () => {
    const extra = `__tests__/unit/new.test.ts(1,1): error TS2304: Cannot find name 'x'.`
    const outcome = evaluate(`${ONE_A}\n${MULTILINE_B}\n${extra}\n`, BASELINE)
    expect(outcome.exitCode).toBe(1)
    expect(outcome.lines.join('\n')).toContain('__tests__/unit/new.test.ts TS2304: baseline 0, now 1')
  })

  it('fails on a fall and says to run --update', () => {
    const outcome = evaluate(`${ONE_A}\n`, BASELINE)
    const text = outcome.lines.join('\n')
    expect(outcome.exitCode).toBe(1)
    expect(outcome.write).toBeNull()
    expect(text).toContain('the baseline is stale')
    expect(text).toContain(`${B} TS2322: baseline 1, now 0`)
    expect(text).toContain('npm run typecheck:tests -- --update')
  })

  it.each(['web/e2e/l1/x.spec.ts', 'web/scripts/x.ts', 'lib/thing.ts'])('counts an error in %s, as in any file it reads', (file) => {
    const error = `${file}(1,1): error TS2322: Type 'string' is not assignable to type 'number'.`
    const outcome = evaluate(`${ONE_A}\n${error}\n${MULTILINE_B}\n`, BASELINE)
    expect(outcome.exitCode).toBe(1)
    expect(outcome.lines.join('\n')).toContain(`${file} TS2322: baseline 0, now 1`)
  })

  it('normalises absolute paths under the repository root', () => {
    const absolute = `${join(REPO_ROOT, A)}(3,7): error TS2554: Expected 2 arguments, but got 3.`
    expect(evaluate(`${absolute}\n${MULTILINE_B}\n`, BASELINE).exitCode).toBe(0)
  })

  it('fails on output that is not a file diagnostic, such as a broken config', () => {
    const outcome = evaluate(`error TS5023: Unknown compiler option 'bogus'.\n`, {})
    expect(outcome.exitCode).toBe(1)
    expect(outcome.lines.join('\n')).toContain('TS5023')
  })

  describe('--update', () => {
    it('refuses a rise and writes nothing', () => {
      const outcome = evaluate(`${TWO_A}\n`, BASELINE, true)
      const text = outcome.lines.join('\n')
      expect(outcome.exitCode).toBe(1)
      expect(outcome.write).toBeNull()
      expect(text).toContain('refused')
      expect(text).toContain(`${A} TS2554: baseline 1, now 2`)
    })

    it('refuses a new file even when other counts fall', () => {
      const extra = `__tests__/unit/new.test.ts(1,1): error TS2304: Cannot find name 'x'.`
      const outcome = evaluate(`${extra}\n`, BASELINE, true)
      expect(outcome.exitCode).toBe(1)
      expect(outcome.write).toBeNull()
    })

    it('lowers counts and removes entries that reached zero, keys sorted', () => {
      const baseline: Counts = { [B]: { TS2322: 1 }, [A]: { TS2554: 3, TS2345: 1 } }
      const outcome = evaluate(`${TWO_A}\n`, baseline, true)
      expect(outcome.exitCode).toBe(0)
      expect(outcome.write).toBe(`${JSON.stringify({ [A]: { TS2554: 2 } }, null, 2)}\n`)
    })

    it('writes nothing when the baseline is already current', () => {
      const outcome = evaluate(`${ONE_A}\n${MULTILINE_B}\n`, BASELINE, true)
      expect(outcome.exitCode).toBe(0)
      expect(outcome.write).toBeNull()
    })
  })
})

describe('checkProject', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'typecheck-tests-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  function check(files: Record<string, string>, compilerOptions: Record<string, unknown> = {}): string {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    const config = { compilerOptions: { noEmit: true, strict: true, types: [], lib: ['es2022'], ...compilerOptions }, include: ['*.ts'] }
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify(config))
    return call('checkProject', join(dir, 'tsconfig.json')) as string
  }

  it('says nothing of a clean project', () => {
    expect(check({ 'a.ts': 'export const n: number = 1\n' })).toBe('')
  })

  it('reports a type error beside a syntax error in another file', () => {
    const output = check({ 'broken.ts': 'export const = 1\n', 'typed.ts': "export const n: number = 'x'\n" })
    expect(output).toMatch(/^broken\.ts\(1,14\): error TS1\d+: /m)
    expect(output).toMatch(/^typed\.ts\(1,14\): error TS2322: /m)
  })

  it('reports a broken config', () => {
    expect(check({ 'a.ts': 'export {}\n' }, { bogus: true })).toContain('error TS5023')
  })
})
