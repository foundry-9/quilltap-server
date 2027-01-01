/**
 * Whispered ad-hoc announcements (Insert Announcement composer).
 *
 * Two things are load-bearing here and both are about the same failure: a
 * whisper aimed at nobody. `resolveAnnouncementAudience` refuses ids that are
 * not live participants of the chat, and `postAdhocAnnouncement` collapses an
 * empty audience to NULL rather than storing `[]` — a stored empty array reads
 * as "whispered to no one", which every downstream visibility check would treat
 * as public anyway, but only by accident.
 */

import {
  postAdhocAnnouncement,
  type AnnouncerSender,
} from '@/lib/services/announcer/writer'
import { resolveAnnouncementAudience } from '@/lib/services/announcer/audience'
import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'

const CHAT_ID = '11111111-1111-4111-8111-111111111111'
const ALICE_PARTICIPANT = '22222222-2222-4222-8222-222222222222'
const BOB_PARTICIPANT = '33333333-3333-4333-8333-333333333333'
const GONE_PARTICIPANT = '44444444-4444-4444-8444-444444444444'
const STRANGER_PARTICIPANT = '55555555-5555-4555-8555-555555555555'

const STAFF_SENDER: AnnouncerSender = { kind: 'staff', staffId: 'host' }

const ANNOUNCER = 'char-off-scene'

const NAMES: Record<string, string> = {
  'char-alice': 'Alice',
  'char-bob': 'Bob',
  'char-gone': 'Gone',
}

const seat = (id: string, characterId: string, over: Record<string, unknown> = {}) => ({
  id, characterId, type: 'CHARACTER', status: 'active', controlledBy: 'llm', displayOrder: 0, removedAt: null, ...over,
})

/** Bob goes about as Count Orlov. */
const BOB_DISGUISED = {
  id: 'row-1', chatId: CHAT_ID, participantId: BOB_PARTICIPANT, characterId: 'char-bob', kind: 'on', entryIndex: 0,
  effectiveAt: '2026-12-02T10:00:00.000Z', createdAt: '2026-12-02T10:00:00.000Z',
  disguiseId: 'disguise-1', disguiseName: 'Count Orlov', announcement: 'swap', knownTo: [], outfitEntryBefore: null,
  snapshot: { disguiseId: 'disguise-1', name: 'Count Orlov', aliases: [], physicalPrompts: {}, takenAt: '2026-12-02T10:00:00.000Z' },
}

let repos: FakeRepositories

/** A chat with Alice and Bob present and one participant already removed. */
function primeChat(rows: unknown[] = [], readable: Record<string, string> = NAMES) {
  const named = (id: string) => ({ id, name: readable[id], aliases: [] })
  repos = useFakeRepositories({
    chats: {
      findById: (async () => ({
        id: CHAT_ID,
        participants: [
          seat(ALICE_PARTICIPANT, 'char-alice'),
          seat(BOB_PARTICIPANT, 'char-bob', { status: 'silent' }),
          seat(GONE_PARTICIPANT, 'char-gone', { status: 'removed', removedAt: '2026-01-01T00:00:00.000Z' }),
        ],
      })) as never,
      addMessage: (async () => undefined) as never,
    },
    characters: {
      findById: (async (id: string) => (readable[id] ? named(id) : null)) as never,
      // As the repository behaves: a character whose vault cannot be read is left out of a batch.
      findByIds: (async (ids: string[]) => ids.filter(id => readable[id]).map(named)) as never,
    },
    disguiseTimeline: { findByChatId: (async () => rows) as never },
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  primeChat()
})

describe('resolveAnnouncementAudience', () => {
  it('treats an omitted or empty audience as public', async () => {
    for (const requested of [undefined, null, []]) {
      const resolved = await resolveAnnouncementAudience(CHAT_ID, requested)
      expect(resolved.targetParticipantIds).toBeNull()
      expect(resolved.unknownIds).toEqual([])
    }
  })

  it('resolves live participants and names them', async () => {
    const resolved = await resolveAnnouncementAudience(CHAT_ID, [
      ALICE_PARTICIPANT,
      BOB_PARTICIPANT,
    ], ANNOUNCER)
    expect(resolved.targetParticipantIds).toEqual([ALICE_PARTICIPANT, BOB_PARTICIPANT])
    expect(resolved.targetNames).toEqual(['Alice', 'Bob'])
    expect(resolved.unknownIds).toEqual([])
  })

  it('collapses duplicates', async () => {
    const resolved = await resolveAnnouncementAudience(CHAT_ID, [
      ALICE_PARTICIPANT,
      ALICE_PARTICIPANT,
    ])
    expect(resolved.targetParticipantIds).toEqual([ALICE_PARTICIPANT])
  })

  it('reports a participant who has left the scene as unknown', async () => {
    const resolved = await resolveAnnouncementAudience(CHAT_ID, [GONE_PARTICIPANT])
    expect(resolved.unknownIds).toEqual([GONE_PARTICIPANT])
    expect(resolved.targetParticipantIds).toBeNull()
  })

  it('reports an id belonging to no participant of this chat', async () => {
    const resolved = await resolveAnnouncementAudience(CHAT_ID, [
      ALICE_PARTICIPANT,
      STRANGER_PARTICIPANT,
    ])
    expect(resolved.targetParticipantIds).toEqual([ALICE_PARTICIPANT])
    expect(resolved.unknownIds).toEqual([STRANGER_PARTICIPANT])
  })

  it('names a character it cannot read rather than dropping the target', async () => {
    primeChat([], { 'char-bob': 'Bob' })
    const resolved = await resolveAnnouncementAudience(CHAT_ID, [ALICE_PARTICIPANT], ANNOUNCER)
    expect(resolved.targetParticipantIds).toEqual([ALICE_PARTICIPANT])
    expect(resolved.targetNames).toEqual(['Someone'])
  })

  it('names a disguised seat by the disguise', async () => {
    primeChat([BOB_DISGUISED])
    const resolved = await resolveAnnouncementAudience(CHAT_ID, [ALICE_PARTICIPANT, BOB_PARTICIPANT], ANNOUNCER)
    expect(resolved.targetParticipantIds).toEqual([ALICE_PARTICIPANT, BOB_PARTICIPANT])
    expect(resolved.targetNames).toEqual(['Alice', 'Count Orlov'])
  })

  it('looks through the seat of an announcer who has one', async () => {
    primeChat([BOB_DISGUISED])
    const resolved = await resolveAnnouncementAudience(CHAT_ID, [BOB_PARTICIPANT], 'char-bob')
    expect(resolved.targetNames).toEqual(['Bob'])
  })

  it('names nobody when the disguises cannot be read', async () => {
    repos.failReads('disguiseTimeline', 'findByChatId')
    await expect(resolveAnnouncementAudience(CHAT_ID, [BOB_PARTICIPANT], ANNOUNCER)).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('reads no names for a caller that only checks the ids', async () => {
    repos.failReads('disguiseTimeline', 'findByChatId')
    const resolved = await resolveAnnouncementAudience(CHAT_ID, [BOB_PARTICIPANT])
    expect(resolved).toEqual({ targetParticipantIds: [BOB_PARTICIPANT], targetNames: [], unknownIds: [] })
    expect(repos.mocks.characters.findByIds).not.toHaveBeenCalled()
  })
})

describe('postAdhocAnnouncement', () => {
  const postedMessage = () => repos.mocks.chats.addMessage.mock.calls[0][1] as unknown as Record<string, unknown>

  it('posts publicly when no audience is given', async () => {
    await postAdhocAnnouncement({
      chatId: CHAT_ID,
      contentMarkdown: 'A bell tolls.',
      sender: STAFF_SENDER,
    })
    expect(postedMessage().targetParticipantIds).toBeNull()
  })

  it('stores NULL rather than an empty array for an empty audience', async () => {
    await postAdhocAnnouncement({
      chatId: CHAT_ID,
      contentMarkdown: 'A bell tolls.',
      sender: STAFF_SENDER,
      targetParticipantIds: [],
    })
    expect(postedMessage().targetParticipantIds).toBeNull()
  })

  it('persists the named audience as whisper targets', async () => {
    await postAdhocAnnouncement({
      chatId: CHAT_ID,
      contentMarkdown: 'Only for you.',
      sender: STAFF_SENDER,
      targetParticipantIds: [ALICE_PARTICIPANT, BOB_PARTICIPANT],
    })
    expect(postedMessage().targetParticipantIds).toEqual([ALICE_PARTICIPANT, BOB_PARTICIPANT])
  })

  it('keeps the operator-authored marker on a whispered announcement', async () => {
    // `systemKind: 'announcement'` is what tells the Salon the human wrote this
    // and must always see it — a whisper must not shed that marker.
    await postAdhocAnnouncement({
      chatId: CHAT_ID,
      contentMarkdown: 'Only for you.',
      sender: STAFF_SENDER,
      targetParticipantIds: [ALICE_PARTICIPANT],
    })
    expect(postedMessage().systemKind).toBe('announcement')
  })

  it('whispers under a custom display name just as happily', async () => {
    await postAdhocAnnouncement({
      chatId: CHAT_ID,
      contentMarkdown: 'Psst.',
      sender: { kind: 'custom', displayName: 'A Distant Bell' },
      targetParticipantIds: [ALICE_PARTICIPANT],
    })
    const msg = postedMessage()
    expect(msg.targetParticipantIds).toEqual([ALICE_PARTICIPANT])
    expect(msg.systemSender).toBeNull()
    expect(msg.customAnnouncer).toEqual({ kind: 'custom', displayName: 'A Distant Bell' })
  })
})
