/**
 * @jest-environment node
 *
 * Every worth-ordering in the memory system goes through `salience` or
 * `protection` (memory refactor §3.4, §5 invariant 5). The floored
 * `effectiveWeight` that once leaked into ranking at four call sites is gone;
 * this test keeps it gone: no source file outside `lib/memory/scoring/`
 * mentions it, nor the deleted modules that computed it.
 */

import { readSourceFiles } from '../../../../helpers/source-tree'

const SCAN_DIRS = ['lib', 'app', 'components', 'hooks', 'migrations', 'packages/quilltap/lib', 'packages/quilltap/bin']
const EXTENSIONS = ['.ts', '.tsx', '.js', '.mjs']
const ALLOWED_DIR = 'lib/memory/scoring/'

const FORBIDDEN = [
  /\beffectiveWeight\b/,
  /\bcalculateEffectiveWeight\b/,
  /\brankMemoriesByWeight\b/,
  /memory-weighting/,
  /memory\/reinforced-importance['"]/,
]

// Colocated tests are scanned too, as they always were; only `__tests__` folders are skipped.
// A generated CLI bundle's source is scanned where it lives.
const scan = (roots: string[]) =>
  readSourceFiles({ roots, extensions: EXTENSIONS, includeTests: true, exclude: [/(^|\/)__tests__\//, /\.generated\.js$/] })

describe('scoring chokepoint', () => {
  it('no source file outside lib/memory/scoring/ computes or names the floored weight', () => {
    const files = scan(SCAN_DIRS)
    expect(files.length).toBeGreaterThan(100)

    const offenders: string[] = []
    for (const { rel, text } of files) {
      if (rel.startsWith(ALLOWED_DIR)) continue
      for (const pattern of FORBIDDEN) {
        if (pattern.test(text)) offenders.push(`${rel}: ${pattern}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('no timestamp under lib/memory/ is printed by slicing its first ten characters (#187)', () => {
    // That is the UTC day; a date printed to a model is `memoryDateStamp` on the
    // instance calendar (lib/memory/time/clock.ts).
    const files = scan(['lib/memory'])
    expect(files.length).toBeGreaterThan(20)
    const offenders = files
      .filter(({ text }) => /\.(slice|substring)\(\s*0\s*,\s*10\s*\)/.test(text))
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
  })
})
