/**
 * The character-kind chokepoint fence.
 *
 * A character's kind (roleplay / assistant) is read and compared only in
 * `lib/characters/kind.ts`. Everywhere else asks `resolveCharacterKind` or
 * `isAssistantCharacter`. A hand comparison against a kind literal is how a
 * default drifts: one site treats an absent value as roleplay, another as
 * assistant, and a third kind is missed in half the places that branch.
 *
 * @jest-environment node
 */

import { readSourceFiles } from '../../../helpers/source-tree'

const SCAN_DIRS = ['lib', 'app', 'components', 'hooks']
const CHOKEPOINT = 'lib/characters/kind.ts'

/** `kind === 'assistant'`, `'roleplay' !== x.kind`, and so on. */
const KIND_COMPARISON =
  /\bkind\s*[!=]==?\s*['"](?:roleplay|assistant)['"]|['"](?:roleplay|assistant)['"]\s*[!=]==?\s*[\w.?]*\bkind\b/

describe('character kind chokepoint', () => {
  it('compares a kind literal only in lib/characters/kind.ts', () => {
    const offenders: string[] = []
    for (const { rel, text } of readSourceFiles({ roots: SCAN_DIRS, includeTests: true, exclude: [/(^|\/)__tests__\//] })) {
      if (rel === CHOKEPOINT) continue
      text.split('\n').forEach((line, i) => {
        if (KIND_COMPARISON.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`)
      })
    }

    expect(offenders).toEqual([])
  })

  it('the fence pattern catches the comparisons it is meant to', () => {
    expect(KIND_COMPARISON.test("if (character.kind === 'assistant') {")).toBe(true)
    expect(KIND_COMPARISON.test("c.kind !== 'roleplay'")).toBe(true)
    expect(KIND_COMPARISON.test("'assistant' === character?.kind")).toBe(true)
    expect(KIND_COMPARISON.test("descriptor.kind === 'markdown'")).toBe(false)
    expect(KIND_COMPARISON.test("message.role === 'assistant'")).toBe(false)
  })
})
