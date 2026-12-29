/**
 * The fence helper (`__tests__/helpers/fence.ts`): each way a fence can be
 * worthless fails, with a message that says what to do. The fences below are
 * run on the real tree, on a file whose content they can count on.
 */

import { defineFence, enclosingFunction, type Fence, fenceCases, hitAt } from '../../helpers/fence'

const DOOR = 'lib/utils/title-sort.ts'

/** A fence that holds: `export function compareTitles` is in one file of the folder. */
const SOUND: Fence = {
  name: 'sample',
  door: 'compareTitles',
  roots: ['lib/utils'],
  sees: [DOOR],
  find: /export function compareTitles\b/,
  allowed: { [DOOR]: 'the door itself' },
  catches: ['export function compareTitles(a: string, b: string) {'],
  passes: ["import { compareTitles } from './title-sort'"],
}

/** What a fence says is wrong with it, all its cases together. */
function complaints(change: Partial<Fence>): string[] {
  return fenceCases({ ...SOUND, ...change }).flatMap(({ run }) => {
    try {
      run()
      return []
    } catch (error) {
      return [(error as Error).message]
    }
  })
}

defineFence(SOUND)

it('has nothing to say about a sound fence', () => {
  expect(complaints({})).toEqual([])
})

describe('a scan that sees nothing', () => {
  it('fails on a root that holds no file', () => {
    expect(complaints({ roots: ['lib/utils', 'lib/utilz'] })).toEqual([
      expect.stringMatching(/A root holds no file of the scan[^]*lib\/utilz/),
    ])
  })

  it('fails when a file it must see is not in the scan', () => {
    expect(complaints({ sees: [DOOR, 'server/main.ts'] })).toEqual([
      expect.stringMatching(/A file the fence must see is not in the scan[^]*server\/main\.ts/),
    ])
    expect(complaints({ exclude: [DOOR], allowed: {} })).toEqual([expect.stringContaining('A file the fence must see')])
  })

  it('leaves tests out, whatever the root', () => {
    expect(complaints({ roots: ['__tests__'], sees: ['__tests__/unit/helpers/fence.test.ts'], allowed: {} })).toEqual([
      expect.stringMatching(/A root holds no file[^]*A file the fence must see/),
    ])
  })
})

describe('a match outside the door', () => {
  it('fails, with the door, the place and the line', () => {
    expect(complaints({ allowed: {} })).toEqual([
      expect.stringMatching(/A match outside the door\. Use compareTitles\.\n {2}lib\/utils\/title-sort\.ts: 1 \(baseline 0\)\n {4}lib\/utils\/title-sort\.ts:\d+: export function compareTitles/),
    ])
  })

  it('fails on a count that has grown, and passes one that equals the baseline', () => {
    const find = [/export function compareTitles\b/, /function compareTitles\b/]
    expect(complaints({ allowed: {}, find, baseline: { [DOOR]: 2 } })).toEqual([])
    expect(complaints({ allowed: {}, find, baseline: { [DOOR]: 1 } })).toEqual([
      expect.stringMatching(/A match outside the door[^]*title-sort\.ts: 2 \(baseline 1\)/),
    ])
  })
})

describe('an entry that is no longer needed', () => {
  it('fails on an allowance that matches nothing', () => {
    expect(complaints({ allowed: { ...SOUND.allowed, 'lib/utils/sleep.ts': 'waits for the clock' } })).toEqual([
      expect.stringMatching(/An allowance no longer matches[^]*lib\/utils\/sleep\.ts/),
    ])
  })

  it('fails on a baseline above the tree, for a file that is clean, and at zero', () => {
    const lower = expect.stringContaining('Fewer matches than the baseline: lower it')
    expect(complaints({ allowed: {}, baseline: { [DOOR]: 2 } })).toEqual([lower])
    expect(complaints({ baseline: { 'lib/utils/sleep.ts': 1 } })).toEqual([lower])
    expect(complaints({ baseline: { 'lib/utils/sleep.ts': 0 } })).toEqual([lower])
  })

  it('fails on a baseline for a file that is allowed: one of the two does nothing', () => {
    expect(complaints({ baseline: { [DOOR]: 1 } })).toEqual([expect.stringContaining('Fewer matches than the baseline')])
  })
})

it('fails on a reason that says nothing', () => {
  expect(complaints({ allowed: { [DOOR]: 'the door' } })).toEqual([expect.stringMatching(/at least three words[^]*title-sort\.ts: 'the door'/)])
  expect(complaints({ allowed: { [DOOR]: 'home (§ 5)' } })).toEqual([expect.stringContaining('at least three words')])
})

describe('the planted cases', () => {
  it('fail on a sample the fence cannot catch', () => {
    expect(complaints({ catches: ['export const compareTitles = () => 0'] })).toEqual([
      expect.stringMatching(/A sample it must catch is not caught[^]*export const compareTitles/),
    ])
  })

  it('fail on a sample it must let through', () => {
    expect(complaints({ passes: ['export function compareTitles() {'] })).toEqual([expect.stringContaining('let through is caught')])
  })

  it('fail on a match in a comment, which only a search of the raw text can make', () => {
    const find: Fence['find'] = (file) => (file.text.includes('export function compareTitles') ? [{ line: 1, text: 'raw' }] : [])
    expect(complaints({ find })).toEqual([expect.stringContaining('A sample inside a comment is caught')])
  })

  it('fail on a search that loses the code after a string with a glob in it', () => {
    const find: Fence['find'] = (file) => {
      const blind = file.text.replace(new RegExp(String.raw`/\*[^]*?\*/|//.*`, 'g'), '')
      return blind.includes('export function compareTitles') ? [{ line: 1, text: 'blind' }] : []
    }
    expect(complaints({ find })).toEqual([expect.stringContaining('lost after a string that holds a glob')])
  })

  it('stand in the first root, for a search that looks at the path', () => {
    const seen: string[] = []
    const find: Fence['find'] = (file) => {
      if (file.rel.includes('planted')) seen.push(file.rel)
      return []
    }
    complaints({ find })
    expect(new Set(seen)).toEqual(new Set(['lib/utils/planted.ts']))
  })
})

describe('an allowance by function', () => {
  const byFunction: Partial<Fence> = {
    find: /\.localeCompare\(/,
    catches: ['return a.localeCompare(b)'],
    passes: ['return compareTitles(a, b)'],
    roots: [DOOR],
  }

  it('covers its own function, and is stale for another', () => {
    expect(complaints({ ...byFunction, allowed: { [`${DOOR}#compareText`]: 'the door itself' } })).toEqual([])
    expect(complaints({ ...byFunction, allowed: { [`${DOOR}#somethingElse`]: 'the door itself' } })).toEqual([
      expect.stringMatching(/A match outside the door[^]*\(in compareText\)/),
      expect.stringMatching(/An allowance no longer matches[^]*#somethingElse/),
    ])
  })

  describe('that states how many matches it covers', () => {
    // `compareText` has one match of the first pattern and one of the second.
    const two: Partial<Fence> = { ...byFunction, find: [/\.localeCompare\(/, /\ba\.localeCompare\(/] }
    const covering = (matches: number) => ({ [`${DOOR}#compareText`]: { reason: 'the door itself', matches } })

    it('holds when the count is the tree\'s', () => {
      expect(complaints({ ...two, allowed: covering(2) })).toEqual([])
      expect(complaints({ ...two, allowed: { [`${DOOR}#compareText`]: 'the door itself' } })).toEqual([])
    })

    it('fails on one match more, and names them', () => {
      expect(complaints({ ...two, allowed: covering(1) })).toEqual([
        expect.stringMatching(/more matches than it states[^]*#compareText: 2 \(states 1\)[^]*title-sort\.ts:\d+/),
      ])
    })

    it('asks for the number to be lowered when there are fewer', () => {
      expect(complaints({ ...two, allowed: covering(3) })).toEqual([
        expect.stringMatching(/fewer matches than it states: lower the number[^]*#compareText: 2 \(states 3\)/),
      ])
    })

    it('is stale without a match, and needs a reason, as any other', () => {
      expect(complaints({ ...two, allowed: { ...covering(2), [`${DOOR}#gone`]: { reason: 'it was here once', matches: 1 } } })).toEqual([
        expect.stringMatching(/An allowance no longer matches[^]*#gone/),
      ])
      expect(complaints({ ...two, allowed: { [`${DOOR}#compareText`]: { reason: 'the door', matches: 2 } } })).toEqual([
        expect.stringMatching(/at least three words[^]*'the door'/),
      ])
    })
  })
})

describe('enclosingFunction', () => {
  it.each([
    ['a declaration', 'function outer() { return HERE }', 'outer'],
    ['a name given an arrow', 'const outer = async () => { await HERE }', 'outer'],
    ['a method', 'class A { outer() { return HERE } }', 'outer'],
    ['a property', 'const o = { outer: () => HERE }', 'outer'],
    ['a constructor', 'class A { constructor() { this.x = HERE } }', 'constructor'],
    ['a callback, which belongs to the function around it', 'function outer() { list.map((x) => HERE) }', 'outer'],
    ['the inner of two', 'function first() { function outer() { return HERE } }', 'outer'],
    ['none', 'const x = HERE', undefined],
  ])('names %s', (_what, source, name) => {
    let seen: string | undefined = 'never run'
    const find: Fence['find'] = (file) => {
      const at = file.code.indexOf('HERE')
      if (at === -1) return []
      seen = enclosingFunction(file, at)
      return [hitAt(file, at, 4)]
    }
    complaints({ find, catches: [source] })
    expect(seen).toBe(name)
  })
})

it('cannot be written without planted cases, or without a file to see', () => {
  // Held by `npm run typecheck:tests`: each is `true` only while an empty list does not fit.
  const refused: [
    readonly [] extends Fence['catches'] ? false : true,
    readonly [] extends Fence['passes'] ? false : true,
    readonly [] extends Fence['sees'] ? false : true,
    Omit<Fence, 'catches'> extends Fence ? false : true,
  ] = [true, true, true, true]
  expect(refused).not.toContain(false)
})
