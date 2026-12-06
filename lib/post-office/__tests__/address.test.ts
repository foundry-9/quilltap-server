/**
 * The addressing door's disguise recipient (`disguiseRecipient`): a disguise
 * by id goes by the newest name a ledger row gives it, reaches the present
 * seat wearing it in the sending chat (else the letter is held), and — for
 * Compose Mail — is refused unless it was worn in that chat. Also: the signer
 * is the disguise the sender's seat wears, picked by the one seat picker.
 */

import { disguiseRecipient, postalIdentityFor } from '../address';
import { getRepositories } from '@/lib/repositories/factory';
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types';

const DISGUISE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const snapshot = (name: string) => ({
  disguiseId: DISGUISE, name, aliases: [], pronouns: null, age: null, identity: null, description: null,
  physicalDescription: null, physicalPrompts: {}, humanoid: true, wearerNotes: null, outfit: [],
  portraitImageId: null, source: null, takenAt: '2026-12-02T10:00:00.000Z',
});

function row(over: Partial<ChatDisguiseTimelineRow>): ChatDisguiseTimelineRow {
  return {
    id: `row-${over.entryIndex ?? 0}`, chatId: 'chat-1', participantId: 'seat-m', characterId: 'char-m', entryIndex: 0,
    effectiveAt: '2026-12-02T10:00:00.000Z', kind: 'on', disguiseId: DISGUISE, disguiseName: 'Captain Ashby Vane',
    snapshot: snapshot('Captain Ashby Vane'), announcement: 'swap', knownTo: [], outfitEntryBefore: null,
    sourceMountPointId: null, sourcePath: null, hostMessageId: null, source: 'operator',
    createdAt: '2026-12-02T10:00:00.000Z',
    ...over,
  } as ChatDisguiseTimelineRow
}

const mara = { id: 'char-m', name: 'Mara', characterDocumentMountPointId: null }

function wire(opts: { chatRows: ChatDisguiseTimelineRow[]; allRows: ChatDisguiseTimelineRow[]; seatStatus?: string }) {
  const chat = {
    id: 'chat-1',
    participants: [
      { id: 'seat-m', type: 'CHARACTER', characterId: 'char-m', controlledBy: 'llm', status: opts.seatStatus ?? 'active' },
    ],
  }
  jest.mocked(getRepositories).mockReturnValue({
    chats: { findById: jest.fn(async () => chat) },
    characters: { findByIdRaw: jest.fn(async (id: string) => (id === 'char-m' ? mara : null)) },
    disguiseTimeline: {
      findByChatId: jest.fn(async () => opts.chatRows),
      findByDisguiseId: jest.fn(async () => opts.allRows),
    },
  } as never)
}

describe('disguiseRecipient', () => {
  it('goes by the newest name a row gives it, and reaches the present wearer', async () => {
    const renamed = row({ entryIndex: 1, kind: 'refresh', effectiveAt: '2026-12-02T10:30:00.000Z', disguiseName: 'Admiral Vane', snapshot: snapshot('Admiral Vane') })
    wire({ chatRows: [row({}), renamed], allRows: [row({}), renamed] })
    const recipient = await disguiseRecipient(DISGUISE, { chatId: 'chat-1', wornInChat: true })
    expect(recipient).toEqual({ kind: 'disguise', disguiseId: DISGUISE, disguiseName: 'Admiral Vane', wearer: mara })
  })

  it('holds the letter when the wearing seat has stepped away', async () => {
    wire({ chatRows: [row({})], allRows: [row({})], seatStatus: 'absent' })
    expect((await disguiseRecipient(DISGUISE, { chatId: 'chat-1', wornInChat: true }))?.wearer).toBeNull()
  })

  it('refuses, with wornInChat, a disguise never worn in the chat', async () => {
    wire({ chatRows: [], allRows: [row({ chatId: 'chat-2' })] })
    expect(await disguiseRecipient(DISGUISE, { chatId: 'chat-1', wornInChat: true })).toBeNull()
    expect(await disguiseRecipient(DISGUISE, { chatId: 'chat-1' })).toEqual(
      expect.objectContaining({ disguiseName: 'Captain Ashby Vane', wearer: null }),
    )
  })
})

describe('postalIdentityFor', () => {
  it('signs as the disguise the sender’s seat wears', async () => {
    wire({ chatRows: [row({})], allRows: [row({})] })
    expect(await postalIdentityFor('chat-1', mara, null)).toEqual({ name: 'Captain Ashby Vane', postalId: DISGUISE, disguiseId: DISGUISE })
  })

  it('signs as the character from a seat that has left', async () => {
    wire({ chatRows: [row({})], allRows: [row({})], seatStatus: 'removed' })
    expect(await postalIdentityFor('chat-1', mara, null)).toEqual({ name: 'Mara', postalId: 'char-m', disguiseId: null })
  })
})
