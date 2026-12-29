/**
 * The opening's fences (docs/developer/features/complete/refactor-green-room-and-opening.md §7).
 *
 * (a) A seat arrives through `seatArrival` (`lib/chat/opening/arrival.ts`), the
 *     only caller of the outfit and inventory appliers — three hand-kept
 *     arrival sequences is how a join came to dress in silence (§1.7.1).
 * (b) `openingState` is written only from `lib/chat/opening/`.
 * (c) The greeting is a turn: its private prompt builder, ladder and recall
 *     copy are gone and stay gone.
 * (d) A `greenRoom` frame is built only by the narrator (`narrator-frames.ts`).
 * (e) The New Chat dialog reads through TanStack Query, never a raw fetch.
 * (f) A test of the chats collection route mocks at most five modules; the
 *     cases it used to drive through `handleCreate` live with their modules.
 * (g) Casting never runs or awaits an opening: the opening waits for the
 *     casting to end (`castings.ts`), so each would wait for the other.
 */

import { readSourceFiles, stripComments } from '../../../../helpers/source-tree'

const sources = (dirs: string[]) => readSourceFiles({ roots: dirs })

const CODE = sources(['lib', 'server', 'web/src'])

/** Files that call `name(` outside comments. */
function callers(name: string): string[] {
  const call = new RegExp(`(?<![\\w.])${name}\\(`)
  return CODE.filter(({ text }) => call.test(stripComments(text))).map(({ rel }) => rel)
}

describe('the opening\'s chokepoints', () => {
  it('(a) only seatArrival applies outfits and arrival inventory', () => {
    expect(callers('applyOutfitSelections').filter((rel) => rel !== 'lib/wardrobe/apply-outfit-selections.ts'))
      .toEqual(['lib/chat/opening/arrival.ts'])
    expect(callers('applyInventoryDefaults').filter((rel) => rel !== 'lib/inventory/apply-defaults.ts'))
      .toEqual(['lib/chat/opening/arrival.ts'])
  })

  it('(b) only lib/chat/opening/ writes the opening state', () => {
    const writers = callers('setOpeningState').filter((rel) => rel !== 'lib/database/repositories/chats.repository.ts')
    expect(writers.filter((rel) => !rel.startsWith('lib/chat/opening/'))).toEqual([])
  })

  it('(c) nothing composes an opener by hand', () => {
    const banned = /\b(generateGreetingMessage|buildChatContext|buildFirstMessageContext|autoGenerateFirstMessage)\b/
    expect(CODE.filter(({ text }) => banned.test(text)).map(({ rel }) => rel)).toEqual([])
  })

  it('(d) a greenRoom frame is built only by the narrator', () => {
    const hand = /kind:\s*'greenRoom'/
    const sanctioned = new Set(['lib/chat/stream-frames.ts', 'lib/chat/opening/narrator-frames.ts'])
    expect(CODE.filter(({ rel, text }) => !sanctioned.has(rel) && hand.test(text)).map(({ rel }) => rel)).toEqual([])
  })

  it('(e) the New Chat dialog never fetches the API by hand', () => {
    const raw = /\bfetch\(\s*[`'"]\/api\/v1\//
    const dialog = sources(['web/src/app/surfaces/new-chat'])
    expect(dialog.length).toBeGreaterThan(5)
    expect(dialog.filter(({ text }) => raw.test(text)).map(({ rel }) => rel)).toEqual([])
  })

  it('(f) every chats collection route test mocks at most five modules', () => {
    // The route tests sit directly in the folder; its subfolders are not scanned.
    const heavy = readSourceFiles({
      roots: ['__tests__/unit/server/routes/v1/chats'],
      extensions: ['.ts'],
      includeTests: true,
      exclude: [/^__tests__\/unit\/server\/routes\/v1\/chats\/[^/]+\//],
    })
      .filter(({ rel }) => /^route\..*\.test\.ts$/.test(rel.split('/').pop()!))
      .map(({ rel, text }) => ({ name: rel.split('/').pop()!, mocks: (text.match(/^jest\.mock\(/gm) ?? []).length }))
      .filter(({ mocks }) => mocks > 5)
    expect(heavy).toEqual([])
  })

  it('(g) casting holds the opening, and never waits for one', () => {
    expect(callers('whileCasting').filter((rel) => rel !== 'lib/chat/opening/castings.ts')).toEqual(['lib/chat/opening/cast.ts'])
    for (const name of ['runOpening', 'waitForOpening', 'waitForCasting']) {
      expect(callers(name)).not.toEqual([])
      expect(callers(name)).not.toContain('lib/chat/opening/cast.ts')
      expect(callers(name)).not.toContain('lib/chat/apply-chat-continuation.ts')
    }
  })
})
