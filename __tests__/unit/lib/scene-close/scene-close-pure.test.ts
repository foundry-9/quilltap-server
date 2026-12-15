/**
 * The pure parts of scene closing: who heard what, the close drafter's
 * parser, which automatic episodes a close replaces, and where a summary fold
 * stops at a close.
 */

import { heardByEachMessage, witnessesOfRange } from '@/lib/memory/extraction/window'
import { parseCloseDraft, type CloseLine } from '@/lib/scene-close/draft'
import { EMPTY_DRAFT_ANSWER } from '@/lib/history/draft'
import { episodesInsideStretch } from '@/lib/scene-close/pass'
import { AUTOMATIC_EPISODE_KEYWORD } from '@/lib/memory/extraction/parse'
import { foldStopAtClose, partitionMessagesIntoTurns } from '@/lib/chat/context-summary'
import type { MessageEvent, Memory } from '@/lib/schemas/types'

function msg(id: string, minute: number, extra: Partial<MessageEvent> = {}): MessageEvent {
  return {
    type: 'message',
    id,
    role: 'ASSISTANT',
    content: `line ${id}`,
    attachments: [],
    createdAt: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(),
    participantId: 'seat-a',
    ...extra,
  } as MessageEvent
}

const seats = [
  { id: 'seat-a', characterId: 'char-a' },
  { id: 'seat-b', characterId: 'char-b' },
  { id: 'seat-c', characterId: 'char-c' },
]

describe('who heard what', () => {
  it('a character who arrived partway is not a witness of what came before', () => {
    const messages = [
      msg('m1', 1),
      msg('add-c', 2, { systemSender: 'host', systemKind: 'add', participantId: null, hostEvent: { participantId: 'seat-c' } }),
      msg('m2', 3),
    ]
    const heard = heardByEachMessage(messages, seats)
    expect(witnessesOfRange(['m1'], heard, seats).sort()).toEqual(['char-a', 'char-b'])
    expect(witnessesOfRange(['m2'], heard, seats).sort()).toEqual(['char-a', 'char-b', 'char-c'])
  })

  it('a departure takes a seat out of the room', () => {
    const messages = [
      msg('rm-b', 1, { systemSender: 'host', systemKind: 'remove', participantId: null, hostEvent: { participantId: 'seat-b' } }),
      msg('m1', 2),
    ]
    const heard = heardByEachMessage(messages, seats)
    expect(witnessesOfRange(['m1'], heard, seats).sort()).toEqual(['char-a', 'char-c'])
  })

  it("a whisper's witnesses are its parties", () => {
    const messages = [msg('w', 1, { targetParticipantIds: ['seat-b'] })]
    const heard = heardByEachMessage(messages, seats)
    expect(witnessesOfRange(['w'], heard, seats).sort()).toEqual(['char-a', 'char-b'])
  })
})

describe('parseCloseDraft', () => {
  const lines: CloseLine[] = [
    { n: 1, messageId: 'm1', createdAt: null, speaker: 'Ada', text: 'Hello', heardBy: ['Ada', 'Bo'], public: true, kind: 'spoken' },
    { n: 2, messageId: 'm2', createdAt: null, speaker: 'Ada', text: 'Psst', heardBy: ['Ada', 'Bo'], public: false, kind: 'spoken' },
    { n: 3, messageId: 'm3', createdAt: null, speaker: 'Bo', text: 'Bye', heardBy: ['Ada', 'Bo'], public: true, kind: 'spoken' },
  ]
  const scopes = [{ label: 'Group: Crew', key: 'group:g1' }, { label: 'Project: Harbour', key: 'project:p1' }]

  it('maps line numbers to messages and keeps suggested scopes on offer', () => {
    const draft = parseCloseDraft(JSON.stringify({
      title: 'Farewells',
      items: [{ lead: 'Goodbye said', text: 'Bo left.', first_line: 3, last_line: 3, scopes: ['Group: Crew', 'Quilltap General'] }],
    }), lines, scopes)
    expect(draft.title).toBe('Farewells')
    expect(draft.items[0]).toMatchObject({ firstMessageId: 'm3', lastMessageId: 'm3', suggestedScopes: ['group:g1'] })
  })

  it('never suggests widening an item drawn from a whisper', () => {
    const draft = parseCloseDraft(JSON.stringify({
      items: [{ lead: 'A secret', text: 'Ada told Bo.', first_line: 1, last_line: 2, scopes: ['Group: Crew'] }],
    }), lines, scopes)
    expect(draft.items[0].suggestedScopes).toEqual([])
  })

  it('a range it cannot match becomes the whole slice', () => {
    const draft = parseCloseDraft(JSON.stringify({ items: [{ lead: 'Talk', text: 'They talked.', first_line: 99 }] }), lines, scopes)
    expect(draft.items[0]).toMatchObject({ firstMessageId: 'm1', lastMessageId: 'm3' })
  })

  it('names an empty answer rather than failing on JSON', () => {
    expect(() => parseCloseDraft('', lines, scopes)).toThrow(EMPTY_DRAFT_ANSWER)
  })
})

describe('episodesInsideStretch', () => {
  const mem = (id: string, extra: Partial<Memory>): Memory =>
    ({ id, kind: 'episodic', source: 'AUTO', relatedMemoryIds: [], keywords: [AUTOMATIC_EPISODE_KEYWORD], ...extra } as Memory)

  it('never picks a per-turn EVENT memory (episodic, AUTO, no episode marker)', () => {
    const turnEvent = mem('turn-event', { sourceMessageId: 's2', keywords: ['past', 'scope: narrow', 'history'] })
    const episode = mem('episode', { sourceMessageId: 's2' })
    expect(episodesInsideStretch([turnEvent, episode], new Set(['s1', 's2', 's3']), new Set())).toEqual(['episode'])
  })

  it('retires automatic episodes inside the stretch, not one that straddles its start', () => {
    const memories = [
      mem('inside', { sourceMessageId: 's2' }),
      mem('straddle', { sourceMessageId: 's3', relatedMemoryIds: ['frag'] }),
      mem('frag', { kind: 'semantic', sourceMessageId: 'before1' }),
      mem('outside', { sourceMessageId: 'after1' }),
      mem('closed', { sourceMessageId: 's2', sceneCloseId: 'c1' }),
    ]
    expect(episodesInsideStretch(memories, new Set(['s1', 's2', 's3']), new Set(['before1']))).toEqual(['inside'])
  })
})

describe('foldStopAtClose', () => {
  const user = (id: string, minute: number) => msg(id, minute, { role: 'USER', participantId: 'seat-u' })
  const all = [
    user('u1', 1), msg('a1', 2),
    user('u2', 3), msg('a2', 4),
    user('u3', 5), msg('a3', 6),
    user('u4', 7), msg('a4', 8),
  ]
  const turns = partitionMessagesIntoTurns(all)

  it('stops at the last whole turn before a close inside the batch', () => {
    expect(foldStopAtClose(turns, all, [{ throughMessageId: 'a2', throughAt: all[3].createdAt! }], 1, 4)).toBe(2)
  })

  it('cuts where it would have when no close is inside the batch', () => {
    expect(foldStopAtClose(turns, all, [{ throughMessageId: 'a4', throughAt: all[7].createdAt! }], 1, 4)).toBe(4)
    expect(foldStopAtClose(turns, all, [], 1, 4)).toBe(4)
  })

  it('never stops before folding at least one turn', () => {
    expect(foldStopAtClose(turns, all, [{ throughMessageId: 'u1', throughAt: all[0].createdAt! }], 1, 4)).toBe(4)
  })
})
