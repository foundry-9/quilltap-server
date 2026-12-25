/**
 * One door for "which prompt does this character start with":
 * `resolveDefaultSystemPrompt` (`lib/characters/default-system-prompt.ts`).
 * A server reader that picks `systemPrompts.find(p => p.isDefault)` by hand
 * skips the column and disagrees with every other reader whenever a
 * hand-edited Prompts/ folder flags a different file (#676).
 *
 * The client is out of scope on purpose: hydration settles the flag to the
 * resolver's answer before a character leaves the server, and the Aurora
 * grep-test (`character-page-save-model.test.ts`) forbids the client from
 * re-deriving the order.
 */

import { readSourceFiles } from '../../../helpers/source-tree'

const DOOR = 'lib/characters/default-system-prompt.ts'
const RAW_FLAG_READ = /systemPrompts\s*\??\.\s*find\(\s*\(?\s*\w+(\s*:[^)]*)?\)?\s*=>\s*\w+\.isDefault\s*\)/

describe('default system prompt chokepoint', () => {
  it('no server file picks a character default by the isDefault flag alone', () => {
    const offenders: string[] = []
    for (const { rel, text } of readSourceFiles({ roots: ['lib', 'server/routes'] })) {
      if (rel === DOOR) continue
      text.split('\n').forEach((line, i) => {
        if (RAW_FLAG_READ.test(line)) offenders.push(`${rel}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('the pattern still catches the shape it guards against', () => {
    expect(RAW_FLAG_READ.test('character.systemPrompts.find(p => p.isDefault)')).toBe(true)
    expect(RAW_FLAG_READ.test('character.systemPrompts?.find((p: { isDefault: boolean }) => p.isDefault)')).toBe(true)
  })
})
