/**
 * Reads whose failure used to be told as an answer (refactor 5.1, S1.P20): the
 * scene named a disguised seat by its own name, a letter to a disguise reached
 * "nobody", and a closed scene was "not found". Each fails as the real
 * repository does; `strictly` makes a finder throw that S1.P25 has yet to flip.
 */

import { withStrictRepositoryFailures as strictly } from '@/lib/database/repositories/strict-failures'
import { buildTurnSceneState } from '@/lib/chat/context/turn-scene-state'
import { buildDisguiseLedger } from '@/lib/disguises/ledger'
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader'
import { disguiseRecipient, postalIdentityFor, resolveMailRecipient } from '@/lib/post-office/address'
import { readLetter } from '@/lib/post-office/mailbox'
import { resolveSceneStretch } from '@/lib/scene-close/resolve'
import { readError } from '../../../helpers/sqlite-fault'
import { useFakeRepositories, type FakeRepositories } from '../../../helpers/fake-repositories'

jest.mock('@/lib/disguises/ledger-loader', () => ({ loadDisguiseLedger: jest.fn() }))
jest.mock('@/lib/post-office/mailbox', () => ({ ...jest.requireActual('@/lib/post-office/mailbox'), readLetter: jest.fn() }))

const DISGUISE = '22222222-2222-4222-8222-222222222222'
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
const mara = { id: 'char-m', name: 'Mara', characterDocumentMountPointId: 'vault-m' }
const chat = {
  id: 'chat-1',
  participants: [{ id: 'seat-m', type: 'CHARACTER', characterId: 'char-m', controlledBy: 'llm', status: 'active', displayOrder: 0 }],
  sceneState: {
    location: 'The customs-house steps', updatedAt: '2026-12-02T15:30:00.000Z', updatedAtMessageCount: 10,
    characters: [{ characterId: 'char-m', characterName: 'Mara', action: 'Mara tips her hat.', clothing: 'A wool coat', appearance: null }],
  },
  commonplaceSceneCache: null,
}

let repos: FakeRepositories
beforeEach(() => {
  jest.clearAllMocks()
  repos = useFakeRepositories({
    chats: { findById: async () => chat as never, findByCharacterId: async () => [chat] as never, getEquippedOutfitForCharacter: async () => null, getMessages: async () => [] },
    characters: { findAll: async () => [], findByIds: async () => [mara] as never, findByIdRaw: async () => mara as never },
    disguiseTimeline: { findByDisguiseId: async () => [worn] as never, findByChatIds: async () => [worn] as never },
    chatSceneCloses: { findById: async () => null },
  })
  jest.mocked(loadDisguiseLedger).mockResolvedValue(buildDisguiseLedger([worn] as never))
})

const scene = async () => (await buildTurnSceneState({
  chat: chat as never, provider: 'OPENAI', targetParticipantId: null, sceneTime: null, projectTier: async () => ({ mountPointIds: [], unread: [] }), warnings: [],
})).content

describe('the scene', () => {
  it('names a seat by the disguise it has put on, also when its character cannot be read', async () => {
    repos.failReads('characters', 'findByIds')
    const content = await scene()
    expect(content).toContain('### Captain Ashby Vane')
    expect(content).not.toContain('Mara')
  })

  it('is left out when the disguises cannot be read', async () => {
    // What the loader does from S1.P8 on; it answers "no disguise" until then.
    jest.mocked(loadDisguiseLedger).mockRejectedValue(readError('chat_disguise_timeline'))
    expect(await scene()).not.toContain('Mara')
  })
})

describe('a letter', () => {
  const sender = mara
  it('to a disguise is not "no such recipient" when the disguises cannot be read', async () => {
    repos.failReads('disguiseTimeline', 'findByDisguiseId')
    await expect(disguiseRecipient(DISGUISE, {})).rejects.toThrow('disk I/O error')
  })

  it('that answers one sent to a disguise is not signed with the name behind it when that one cannot be read', async () => {
    jest.mocked(loadDisguiseLedger).mockResolvedValue(buildDisguiseLedger([]))
    jest.mocked(readLetter).mockRejectedValue(readError('doc_mount_documents'))
    await expect(postalIdentityFor('chat-1', sender, 'Mail/one.md')).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('to a name nobody has still answers so', async () => {
    expect(await resolveMailRecipient('Nobody', { userId: 'u', sender })).toBeNull()
    expect(await resolveMailRecipient('Captain Ashby Vane', { userId: 'u', sender })).toMatchObject({ kind: 'disguise' })
  })
})

describe('a closed scene', () => {
  it('that cannot be read is not one that has gone', async () => {
    repos.failReads('chatSceneCloses', 'findById')
    await expect(strictly(() => resolveSceneStretch('close-1'))).rejects.toMatchObject({ code: 'READ_FAILED' })
  })

  it('that has gone is null', async () => {
    expect(await resolveSceneStretch('close-1')).toBeNull()
  })
})
