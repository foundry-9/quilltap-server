/**
 * A disguise that cannot be read is not "no disguise" (refactor 5.1, S1.P8,
 * L004). Mara sits in the room as Captain Ashby Vane. Every reader of the
 * ledger rejects when it cannot be read, or answers something that names
 * nobody; none answers "Mara". The next call, once the read works, is right.
 */

import { loadOutwardCast, loadSeatNameTerms, loadUserBinding, ROOM_VIEWER } from '@/lib/characters/outward'
import { loadSpeakerNames, nameOfSeatNow } from '@/lib/chat/speaker-names'
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader'
import { disguiseNamesKnownTo } from '@/lib/disguises/memory-names'
import { disguisedVaultTargets, hiddenPeerCharacterIds, narrowRowNamingDisguisedVault } from '@/lib/disguises/vault-privacy'
import { postalIdentityFor } from '@/lib/post-office/address'
import { toolWhisperContextFor } from '@/lib/services/chat-message/tool-whisper-context'
import { resolveUserIdentity } from '@/lib/services/chat-message/user-identity-resolver.service'
import { resolveActorOrigin } from '@/lib/tools/handlers/doc-edit/shared'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

const DISGUISE = '22222222-2222-4222-8222-222222222222'
const UNREADABLE = { unreadable: true, code: 'READ_FAILED' }

const worn = {
  id: 'row-0', chatId: 'chat-1', participantId: 'seat-m', characterId: 'char-m', entryIndex: 0, kind: 'on',
  effectiveAt: '2026-12-02T15:45:00.000Z', createdAt: '2026-12-02T15:45:00.000Z', disguiseId: DISGUISE, disguiseName: 'Captain Ashby Vane',
  snapshot: {
    disguiseId: DISGUISE, name: 'Captain Ashby Vane', aliases: [], pronouns: null, age: null, identity: null, description: null,
    physicalDescription: null, physicalPrompts: {}, humanoid: true, wearerNotes: null, outfit: [], portraitImageId: null, source: null,
    takenAt: '2026-12-02T15:45:00.000Z',
  },
  announcement: 'swap', knownTo: [], outfitEntryBefore: null, sourceMountPointId: null, sourcePath: null, hostMessageId: null, source: 'operator',
}
const mara = { id: 'char-m', name: 'Mara', aliases: [], description: 'A smuggler', controlledBy: 'user', characterDocumentMountPointId: 'vault-m' }
const tobias = { id: 'char-t', name: 'Tobias', aliases: [], description: 'A clerk', controlledBy: 'llm', characterDocumentMountPointId: 'vault-t' }
const chat = {
  id: 'chat-1',
  allowCrossCharacterVaultReads: true,
  participants: [
    { id: 'seat-m', type: 'CHARACTER', characterId: 'char-m', controlledBy: 'user', status: 'active', displayOrder: 0 },
    { id: 'seat-t', type: 'CHARACTER', characterId: 'char-t', controlledBy: 'llm', status: 'active', displayOrder: 1 },
  ],
} as never as Parameters<typeof resolveUserIdentity>[2]

const rowOf = async (id: string) => [mara, tobias].find((c) => c.id === id) as never

let repos: FakeRepositories
beforeEach(() => {
  repos = useFakeRepositories({
    chats: { findById: async () => chat as never },
    characters: {
      findById: rowOf,
      findByIdRaw: rowOf,
      findByIds: async (ids) => [mara, tobias].filter((c) => ids.includes(c.id)) as never,
      findUserControlled: async () => [mara] as never,
    },
    docMountPoints: { findById: async () => ({ id: 'vault-m', name: 'Mara Character Vault' }) as never },
    disguiseTimeline: { findByChatId: async () => [worn] as never },
  })
})

/** The ledger's read fails; answers how to mend it. */
const breakLedger = () => {
  repos.failReads('disguiseTimeline', 'findByChatId')
  return () => repos.mocks.disguiseTimeline.findByChatId.mockImplementation(async () => [worn] as never)
}

describe('the ledger', () => {
  it('rejects when it cannot be read, and is read again by the next call', async () => {
    const mend = breakLedger()
    await expect(loadDisguiseLedger('chat-1')).rejects.toMatchObject(UNREADABLE)
    mend()
    expect((await loadDisguiseLedger('chat-1')).currentWearing('seat-m')?.snapshot.name).toBe('Captain Ashby Vane')
  })

  it('is empty for a chat nobody has worn one in, and for no chat', async () => {
    repos.mocks.disguiseTimeline.findByChatId.mockResolvedValue([])
    expect((await loadDisguiseLedger('chat-1')).isEmpty).toBe(true)
    expect((await loadDisguiseLedger(null)).isEmpty).toBe(true)
  })
})

describe('the cast and the names', () => {
  it.each<[string, () => Promise<unknown>]>([
    ['the cast', () => loadOutwardCast(chat, ROOM_VIEWER)],
    ['the {{user}} binding', () => loadUserBinding(chat)],
    ['the names a seat answers to', () => loadSeatNameTerms(chat, 'seat-m')],
    ['the speaker names', () => loadSpeakerNames(chat)],
    ['the name of a seat now', () => nameOfSeatNow(chat, 'seat-m')],
    ['who the operator is', () => resolveUserIdentity(repos.container, 'user-1', chat)],
  ])('%s: rejects while the ledger cannot be read, and names the disguise once it can', async (_what, read) => {
    const mend = breakLedger()
    await expect(read()).rejects.toMatchObject(UNREADABLE)
    mend()
    await expect(read()).resolves.toBeTruthy()
  })

  it('the cast rejects when the characters cannot be read', async () => {
    repos.failReads('characters', 'findByIds')
    await expect(loadOutwardCast(chat, ROOM_VIEWER)).rejects.toMatchObject(UNREADABLE)
  })

  it('the cast still leaves out one character the list left out', async () => {
    repos.mocks.characters.findByIds.mockResolvedValue([mara] as never)
    const cast = await loadOutwardCast(chat, ROOM_VIEWER)
    expect(cast.seat('seat-t')).toBeNull()
    expect(cast.seat('seat-m')?.outward.name).toBe('Captain Ashby Vane')
  })
})

describe("a wearer's vault", () => {
  const NAMING_IT = 'A document was opened in Mara Character Vault.'

  it('is not offered to a peer while the ledger cannot be read', async () => {
    const mend = breakLedger()
    await expect(hiddenPeerCharacterIds(chat, 'char-t')).rejects.toMatchObject(UNREADABLE)
    mend()
    expect([...(await hiddenPeerCharacterIds(chat, 'char-t'))]).toEqual(['char-m'])
  })

  it('has no usual audience while the ledger cannot be read', async () => {
    breakLedger()
    await expect(disguisedVaultTargets(chat, 'seat-m', null)).rejects.toMatchObject(UNREADABLE)
    await expect(narrowRowNamingDisguisedVault(chat, NAMING_IT, null)).rejects.toMatchObject(UNREADABLE)
  })

  it.each([['characters', 'findByIdRaw'], ['docMountPoints', 'findById']] as const)(
    'is not named in public when %s.%s fails', async (key, method) => {
      repos.failReads(key, method as never)
      await expect(narrowRowNamingDisguisedVault(chat, NAMING_IT, null)).rejects.toMatchObject(UNREADABLE)
    })

  it('is read in private when a reply is saved and the ledger cannot be read', async () => {
    breakLedger()
    // The reply is written by then: its tool results go to the caller and the operator alone.
    expect((await toolWhisperContextFor(chat, 'seat-t', 'seat-m')).disguisedVaultTargets).toEqual(['seat-t', 'seat-m'])
    expect((await toolWhisperContextFor(chat, 'seat-t', null)).disguisedVaultTargets).toEqual(['seat-t'])
  })
})

describe('what is written outside a prompt', () => {
  it('a letter is not signed when the disguise, or the chat, cannot be read', async () => {
    const mend = breakLedger()
    await expect(postalIdentityFor('chat-1', mara as never, null)).rejects.toMatchObject(UNREADABLE)
    mend()
    expect((await postalIdentityFor('chat-1', mara as never, null)).name).toBe('Captain Ashby Vane')
    repos.failReads('chats', 'findById')
    await expect(postalIdentityFor('chat-1', mara as never, null)).rejects.toMatchObject(UNREADABLE)
  })

  it('a memory is not told that its subject had no other name', async () => {
    breakLedger()
    await expect(disguiseNamesKnownTo(chat, 'char-m', 'char-t')).rejects.toMatchObject(UNREADABLE)
  })

  it.each([['disguiseTimeline', 'findByChatId'], ['chats', 'findById']] as const)(
    "the Librarian's line names nobody when %s.%s fails", async (key, method) => {
      const context = { userId: 'user-1', chatId: 'chat-1', characterId: 'char-m' }
      expect(await resolveActorOrigin(context)).toEqual({ kind: 'by-character', characterName: 'Captain Ashby Vane' })
      repos.failReads(key, method as never)
      expect(await resolveActorOrigin(context)).toEqual({ kind: 'by-character', characterName: 'A character' })
    })
})
