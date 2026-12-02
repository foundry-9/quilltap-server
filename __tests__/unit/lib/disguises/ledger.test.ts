/**
 * @jest-environment node
 *
 * The disguise ledger's selectors (disguises spec, "Tests": ledger selectors):
 * wearings, `knownTo` growth, a reveal closing a covert wearing, "everyone"
 * covering a later arrival, baseline rows, and names by time (rule 1).
 */

import { buildDisguiseLedger, EMPTY_DISGUISE_LEDGER } from '@/lib/disguises/ledger'
import { SpeakerNameBook, nameInForce } from '@/lib/chat/speaker-name-book'
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types'
import type { DisguiseSnapshot } from '@/lib/schemas/disguise.types'

const CHAT = '11111111-1111-4111-8111-111111111111'
let n = 0
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`

function snapshot(name: string, id = uuid()): DisguiseSnapshot {
  return {
    disguiseId: id,
    name,
    aliases: [],
    pronouns: null,
    age: null,
    identity: null,
    description: null,
    physicalDescription: null,
    physicalPrompts: {},
    humanoid: true,
    wearerNotes: null,
    outfit: [],
    portraitImageId: null,
    source: null,
    takenAt: '2026-12-02T10:00:00.000Z',
  }
}

function row(over: Partial<ChatDisguiseTimelineRow> & Pick<ChatDisguiseTimelineRow, 'kind' | 'entryIndex' | 'effectiveAt'>): ChatDisguiseTimelineRow {
  return {
    id: uuid(),
    chatId: CHAT,
    participantId: 'seat-w',
    characterId: 'char-w',
    disguiseId: over.snapshot?.disguiseId ?? null,
    disguiseName: over.snapshot?.name ?? null,
    snapshot: null,
    announcement: 'swap',
    knownTo: [],
    outfitEntryBefore: null,
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: null,
    source: 'operator',
    createdAt: over.effectiveAt,
    ...over,
  }
}

const orlov = snapshot('Count Orlov')
const vane = snapshot('Lady Vane')

describe('wearings', () => {
  it('is empty with no rows', () => {
    expect(EMPTY_DISGUISE_LEDGER.isEmpty).toBe(true)
    expect(EMPTY_DISGUISE_LEDGER.currentWearing('seat-w')).toBeNull()
  })

  it('opens on `on`, closes on `off`, and an `on` over an open wearing closes it at the same instant', () => {
    const ledger = buildDisguiseLedger([
      row({ kind: 'on', entryIndex: 0, effectiveAt: '2026-12-02T10:00:00.000Z', snapshot: orlov }),
      row({ kind: 'on', entryIndex: 1, effectiveAt: '2026-12-02T11:00:00.000Z', snapshot: vane }),
      row({ kind: 'off', entryIndex: 2, effectiveAt: '2026-12-02T12:00:00.000Z' }),
    ])
    const [first, second] = ledger.wearingsOf('seat-w')
    expect(first.snapshot.name).toBe('Count Orlov')
    expect(first.to).toBe('2026-12-02T11:00:00.000Z')
    expect(second.from).toBe('2026-12-02T11:00:00.000Z')
    expect(second.to).toBe('2026-12-02T12:00:00.000Z')
    expect(ledger.currentWearing('seat-w')).toBeNull()
    expect(ledger.wearingAt('seat-w', '2026-12-02T10:30:00.000Z')?.snapshot.name).toBe('Count Orlov')
    expect(ledger.wearingAt('seat-w', '2026-12-02T11:00:00.000Z')?.snapshot.name).toBe('Lady Vane')
    expect(ledger.wearingAt('seat-w', '2026-12-02T09:00:00.000Z')).toBeNull()
  })

  it('reads a missing or unparsable time as now', () => {
    const ledger = buildDisguiseLedger([row({ kind: 'on', entryIndex: 0, effectiveAt: '2026-12-02T10:00:00.000Z', snapshot: orlov })])
    expect(ledger.wearingAt('seat-w', null)?.snapshot.name).toBe('Count Orlov')
    expect(ledger.wearingAt('seat-w', 'not a time')?.snapshot.name).toBe('Count Orlov')
  })

  it('covers the whole seat from a chat-start baseline row', () => {
    const ledger = buildDisguiseLedger([
      row({ kind: 'on', entryIndex: 0, effectiveAt: '1970-01-01T00:00:00.000Z', snapshot: orlov, announcement: 'arrival', source: 'chat-start' }),
    ])
    expect(ledger.wearingAt('seat-w', '2000-01-01T00:00:00.000Z')?.snapshot.name).toBe('Count Orlov')
  })

  it('a refresh replaces the snapshot from its moment on', () => {
    const renamed = { ...orlov, description: 'Now with a limp.' }
    const ledger = buildDisguiseLedger([
      row({ kind: 'on', entryIndex: 0, effectiveAt: '2026-12-02T10:00:00.000Z', snapshot: orlov }),
      row({ kind: 'refresh', entryIndex: 1, effectiveAt: '2026-12-02T10:30:00.000Z', snapshot: renamed, announcement: 'none' }),
    ])
    const wearing = ledger.currentWearing('seat-w')!
    expect(wearing.snapshot.description).toBe('Now with a limp.')
    expect(ledger.snapshotAt(wearing, '2026-12-02T10:10:00.000Z').description).toBeNull()
  })
})

describe('who is in on it', () => {
  it('grows inside a wearing and never shrinks', () => {
    const ledger = buildDisguiseLedger([
      row({ kind: 'on', entryIndex: 0, effectiveAt: '2026-12-02T10:00:00.000Z', snapshot: orlov, knownTo: ['seat-k'] }),
      row({ kind: 'audience', entryIndex: 1, effectiveAt: '2026-12-02T10:30:00.000Z', disguiseId: orlov.disguiseId, knownTo: ['seat-l'], announcement: 'none' }),
    ])
    const wearing = ledger.currentWearing('seat-w')!
    expect(ledger.knows(wearing, { kind: 'seat', participantId: 'seat-k' })).toBe(true)
    expect(ledger.knows(wearing, { kind: 'seat', participantId: 'seat-l' })).toBe(true)
    expect(ledger.knows(wearing, { kind: 'seat', participantId: 'seat-x' })).toBe(false)
  })

  it('the wearer and the operator always know; the room never does', () => {
    const ledger = buildDisguiseLedger([
      row({ kind: 'on', entryIndex: 0, effectiveAt: '2026-12-02T10:00:00.000Z', snapshot: orlov, knownTo: 'everyone', announcement: 'reveal' }),
    ])
    const wearing = ledger.currentWearing('seat-w')!
    expect(ledger.knows(wearing, { kind: 'seat', participantId: 'seat-w' })).toBe(true)
    expect(ledger.knows(wearing, { kind: 'operator' })).toBe(true)
    expect(ledger.knows(wearing, { kind: 'room' })).toBe(false)
  })

  it('"everyone" covers a seat that joins later', () => {
    const ledger = buildDisguiseLedger([
      row({ kind: 'on', entryIndex: 0, effectiveAt: '2026-12-02T10:00:00.000Z', snapshot: orlov, knownTo: 'everyone' }),
    ])
    expect(ledger.knows(ledger.currentWearing('seat-w')!, { kind: 'seat', participantId: 'seat-newcomer' })).toBe(true)
  })

  it('a reveal on the way out lets everyone in on the wearing it closed', () => {
    const ledger = buildDisguiseLedger([
      row({ kind: 'on', entryIndex: 0, effectiveAt: '2026-12-02T10:00:00.000Z', snapshot: orlov }),
      row({ kind: 'off', entryIndex: 1, effectiveAt: '2026-12-02T11:00:00.000Z', announcement: 'reveal' }),
    ])
    const [closed] = ledger.wearingsOf('seat-w')
    expect(ledger.knows(closed, { kind: 'seat', participantId: 'seat-x' })).toBe(true)
  })
})

describe('rule 1: a line carries the name it was spoken under', () => {
  it('labels a line before, during and after a wearing three ways', () => {
    const ledger = buildDisguiseLedger([
      row({ kind: 'on', entryIndex: 0, effectiveAt: '2026-12-02T10:00:00.000Z', snapshot: orlov }),
      row({ kind: 'off', entryIndex: 1, effectiveAt: '2026-12-02T11:00:00.000Z' }),
    ])
    const own = new Map([['seat-w', 'Wilhelmina'], ['seat-gone', 'Removed Rex']])
    const names = new SpeakerNameBook(own, own, ledger.nameSpans())
    expect(nameInForce(names, 'seat-w', '2026-12-02T09:00:00.000Z')).toBe('Wilhelmina')
    expect(nameInForce(names, 'seat-w', '2026-12-02T10:30:00.000Z')).toBe('Count Orlov')
    expect(nameInForce(names, 'seat-w', '2026-12-02T11:30:00.000Z')).toBe('Wilhelmina')
    // A removed seat keeps its name.
    expect(nameInForce(names, 'seat-gone', '2026-12-02T10:30:00.000Z')).toBe('Removed Rex')
  })
})
