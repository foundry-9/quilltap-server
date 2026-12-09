/**
 * @jest-environment node
 *
 * No `context-summary` rows (refactor 4.17, data-model leftovers §5.2,
 * Phase 4). The summary fold used to write a `type: 'context-summary'` row
 * to `chat_messages` beside `chats.contextSummary`; nothing read it, and
 * `delete-context-summary-rows-v1` removed the stored ones. The type name now
 * appears once, in the retired-type set behind `isRetiredChatEventType`
 * (`lib/schemas/chat.types.ts`), which import and restore use to skip such a
 * row in an old file. A quoted `'context-summary'` anywhere else under
 * `lib/`, `app/` or `components/` is a writer, a reader or a second copy of
 * the predicate coming back.
 *
 * Production sources only: tests may still build such a row to prove it is
 * skipped or ignored.
 */

import { readSourceFiles } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'app', 'components']
const PREDICATE_FILE = 'lib/schemas/chat.types.ts'
const LITERAL = /['"]context-summary['"]/g

describe('no context-summary rows', () => {
  const files = readSourceFiles({ roots: ROOTS, extensions: ['.ts', '.tsx', '.js', '.mjs'] })

  it('scans the production tree', () => {
    expect(files.length).toBeGreaterThan(500)
  })

  it("names 'context-summary' only in the retired-type set", () => {
    const offenders: string[] = []
    for (const { rel, text } of files) {
      if (rel === PREDICATE_FILE) continue
      text.split('\n').forEach((line, i) => {
        if (LITERAL.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`)
        LITERAL.lastIndex = 0
      })
    }
    expect(offenders).toEqual([])
  })

  it('the predicate file spells it once, in RETIRED_CHAT_EVENT_TYPES', () => {
    const file = files.find((f) => f.rel === PREDICATE_FILE)
    expect(file).toBeDefined()
    const lines = file!.text.split('\n').filter((line) => {
      const hit = LITERAL.test(line)
      LITERAL.lastIndex = 0
      return hit
    })
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/RETIRED_CHAT_EVENT_TYPES[^=]*=\s*new Set\(\['context-summary'\]\)/)
  })
})
