/**
 * @jest-environment node
 *
 * #525: scripts/typecheck-tests.mjs compares tsc's errors in __tests__/ and
 * scripts/ with a baseline that may only shrink. These cases feed its parser
 * and comparer canned `tsc --pretty false` output; tsc itself never runs.
 *
 * The script is an ES module that reads import.meta.url, so it is loaded in a
 * plain Node child, the way npm runs it, rather than through Jest's transform.
 */
import { spawnSync } from 'child_process'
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

function evaluate(tscOutput: string, baseline: Counts, update = false): Outcome {
  const program = `
    import { evaluate } from ${JSON.stringify(SCRIPT_URL)}
    let input = ''
    for await (const chunk of process.stdin) input += chunk
    const args = JSON.parse(input)
    process.stdout.write(JSON.stringify(evaluate({ ...args, root: ${JSON.stringify(REPO_ROOT)} })))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
    cwd: REPO_ROOT,
    input: JSON.stringify({ tscOutput, baseline, update }),
    encoding: 'utf8',
  })
  if (result.status !== 0) throw new Error(`child failed: ${result.stderr}`)
  return JSON.parse(result.stdout) as Outcome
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

  it('does not count a diagnostic outside __tests__/ and scripts/, and lists it', () => {
    const outside = `lib/thing.ts(1,1): error TS2322: Type 'string' is not assignable to type 'number'.`
    const plugin = 'plugins/dist/qtap-plugin-x/index.ts(2,20): error TS2307: Cannot find module \'@x/sdk\'.'
    const outcome = evaluate(`${ONE_A}\n${outside}\n${plugin}\n${MULTILINE_B}\n`, BASELINE)
    const text = outcome.lines.join('\n')
    expect(outcome.exitCode).toBe(0)
    expect(text).toContain('Not counted (2')
    expect(text).toContain('lib/thing.ts(1,1)')
    expect(text).toContain('plugins/dist/qtap-plugin-x/index.ts(2,20)')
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
