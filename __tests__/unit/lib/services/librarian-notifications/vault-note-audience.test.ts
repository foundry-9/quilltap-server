/**
 * Who reads a Librarian's note about a document in a character's vault (#1588):
 * the owner and the operator, or the whole room when the vault is open to it.
 * Notes an older version posted to everyone are kept from every seat.
 */

jest.mock('@/lib/disguises/vault-privacy', () => ({ narrowRowNamingDisguisedVault: jest.fn() }))

import { filterWhisperMessages } from '@/lib/chat/context/message-attribution'
import { isUnmarkedVaultNote } from '@/lib/chat/vault-notes'
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id'
import { isMessageVisibleToOperator } from '@/lib/ui/salon/whisper-visibility'
import { narrowRowNamingDisguisedVault } from '@/lib/disguises/vault-privacy'
import * as writer from '@/lib/services/librarian-notifications/writer'
import { useFakeRepositories, type FakeRepositories } from '../../../../helpers/fake-repositories'

let repos: FakeRepositories
const findChat = { mockResolvedValue: (value: unknown) => repos.mocks.chats.findById.mockResolvedValue(value as never) }
const narrowForDisguise = narrowRowNamingDisguisedVault as jest.Mock

const SECRET = 'Find out what became of the brother.'
const ADA_VAULT = 'Ada Character Vault'
const seat = (name: string, over = {}) => ({ id: `seat-${name}`, characterId: name, status: 'active', controlledBy: 'llm', ...over })
const OPERATOR = seat('otto', { controlledBy: 'user' })
const chat = (over = {}) => ({
  id: 'chat', projectId: null, allowCrossCharacterVaultReads: false, impersonatingParticipantIds: [],
  participants: [seat('ada'), seat('bram'), seat('cora'), OPERATOR], ...over,
})
const byAda = { kind: 'by-character' as const, characterName: 'Ada' }
const inVault = { chatId: 'chat', scope: 'document_store' as const, mountPoint: ADA_VAULT }
const uri = 'qtap://Ada%20Character%20Vault/Notes/Brother.md'

const write = (over = {}) => writer.postLibrarianWriteAnnouncement({
  ...inVault, displayTitle: 'Brother.md', uri, origin: byAda, change: { kind: 'created', body: SECRET }, ...over,
})
type Row = Parameters<typeof isUnmarkedVaultNote>[0] & { content: string; participantId: null; targetParticipantIds: string[] | null; role: 'ASSISTANT'; systemSender: 'librarian'; systemKind: string }
const posted = (): Row => repos.mocks.chats.addMessage.mock.calls.at(-1)![1] as never

beforeEach(() => {
  jest.clearAllMocks()
  narrowForDisguise.mockResolvedValue(null)
  const stores = [
    { id: 'vault-ada', name: ADA_VAULT, formerNames: [], storeType: 'character' },
    { id: 'vault-cora', name: 'Cora Character Vault', formerNames: [], storeType: 'character' },
    { id: 'vault-dora', name: 'Dora Character Vault', formerNames: [], storeType: 'character' },
    { id: 'novel', name: 'Novel', formerNames: [], storeType: 'documents' },
  ]
  repos = useFakeRepositories({
    chats: { findById: async () => chat() as never, addMessage: async () => undefined as never },
    docMountPoints: { findAll: async () => stores as never, readEvery: async () => ({ rows: stores, skipped: [] }) as never },
    characters: {
      findHoldersOfStores: async (ids: readonly string[]) =>
        ids.map(id => ({ id: id.replace('vault-', ''), name: id, mountPointId: id, archivedAt: null })) as never,
    },
    projects: { findByIdRaw: async () => ({ id: 'project', officialMountPointId: null }) as never },
    projectDocMountLinks: { findByProjectId: async () => [{ mountPointId: 'vault-cora' }] as never },
  })
})

describe('a note about a character\'s vault', () => {
  it('reaches the owner and the operator, and no other character', async () => {
    await write()
    expect(posted().content).toContain(SECRET)
    expect(posted().targetParticipantIds).toEqual(['seat-ada', 'seat-otto'])
    expect(filterWhisperMessages([posted()], 'seat-cora')).toEqual([])
    expect(filterWhisperMessages([posted()], 'seat-ada')).toHaveLength(1)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['edit', () => write({ change: { kind: 'edited', diff: '+ more' } })],
    ['move', () => writer.postLibrarianMoveAnnouncement({ ...inVault, oldDisplayTitle: 'a', newDisplayTitle: 'b', oldUri: uri, newUri: uri, origin: byAda, isFolder: false })],
    ['copy out', () => writer.postLibrarianCopyAnnouncement({ chatId: 'chat', sourceDisplayTitle: 'a', destDisplayTitle: 'a', sourceMountPoint: ADA_VAULT, destMountPoint: 'Novel', sourceUri: uri, destUri: 'qtap://Novel/a', origin: byAda })],
    ['copy in', () => writer.postLibrarianCopyAnnouncement({ chatId: 'chat', sourceDisplayTitle: 'a', destDisplayTitle: 'a', sourceMountPoint: 'Novel', destMountPoint: ADA_VAULT, sourceUri: 'qtap://Novel/a', destUri: uri, origin: byAda })],
    ['delete', () => writer.postLibrarianDeleteAnnouncement({ ...inVault, displayTitle: 'a', filePath: 'a', origin: byAda })],
    ['blob', () => writer.postLibrarianBlobWriteAnnouncement({ ...inVault, displayTitle: 'a', uri, mimeType: 'image/png', sizeBytes: 1, origin: byAda })],
    ['folder made', () => writer.postLibrarianFolderCreatedAnnouncement({ ...inVault, folderPath: 'a', origin: byAda, hiddenFromCharacters: false })],
    ['folder deleted', () => writer.postLibrarianFolderDeletedAnnouncement({ ...inVault, folderPath: 'a', origin: byAda, hiddenFromCharacters: false })],
    ['refused edit', () => writer.postLibrarianEditRefusedAnnouncement({ chatId: 'chat', displayTitle: 'a', filePath: 'a', mountPoint: 'vault-ada' })],
    ['open', () => writer.postLibrarianOpenAnnouncement({ ...inVault, displayTitle: 'a', filePath: 'a', isNew: false, origin: { kind: 'opened-by-user' } })],
    ['save', () => writer.postLibrarianSaveAnnouncement({ ...inVault, diffContent: 'I\'ve made changes to "a":', quotesClosedFile: false })],
    ['rename', () => writer.postLibrarianRenameAnnouncement({ ...inVault, oldDisplayTitle: 'a', newDisplayTitle: 'b', oldFilePath: 'a', newFilePath: 'b' })],
  ])('has the same audience for every act: %s', async (_act, post) => {
    await post()
    expect(repos.mocks.chats.addMessage).toHaveBeenCalledTimes(1)
    expect(posted().targetParticipantIds).toEqual(['seat-ada', 'seat-otto'])
    // With no seat of their own the operator still sees it, All Whispers off.
    expect(isMessageVisibleToOperator({ ...posted(), targetParticipantIds: ['seat-ada'] }, { showAllWhispers: false, userParticipantIds: new Set() })).toBe(true)
  })

  it('is never public for want of a seat: no owner here, and no operator seat', async () => {
    findChat.mockResolvedValue(chat({ participants: [seat('ada'), seat('bram')] }))
    await write({ mountPoint: 'Dora Character Vault' })
    expect(posted().targetParticipantIds).toEqual([SINGLE_USER_ID])
    await write({ mountPoint: 'self' })
    expect(posted().targetParticipantIds).toEqual([SINGLE_USER_ID])
  })

  it('is the whole room\'s when the vault is open to it', async () => {
    const everyone = ['seat-ada', 'seat-bram', 'seat-cora', 'seat-otto']
    findChat.mockResolvedValue(chat({ allowCrossCharacterVaultReads: true }))
    await write()
    expect(posted().targetParticipantIds).toEqual(everyone)
    expect(filterWhisperMessages([posted()], 'seat-cora')).toHaveLength(1)
    // Shared vaults open only those of the characters present.
    await write({ mountPoint: 'Dora Character Vault' })
    expect(posted().targetParticipantIds).toEqual(['seat-otto'])
    // Linked to the chat's project.
    findChat.mockResolvedValue(chat({ projectId: 'project' }))
    await write({ mountPoint: 'Cora Character Vault' })
    expect(posted().targetParticipantIds).toEqual(everyone)
  })

  it('tells those in on the owner\'s disguise only when the vaults are shared', async () => {
    const inOnIt = ['seat-otto', 'seat-ada', 'seat-bram']
    narrowForDisguise.mockResolvedValue(inOnIt)
    await write()
    expect(posted().targetParticipantIds).toEqual(['seat-ada', 'seat-otto'])
    findChat.mockResolvedValue(chat({ allowCrossCharacterVaultReads: true }))
    await write()
    expect(posted().targetParticipantIds).toEqual(inOnIt)
  })

  it('corrects the room where another tool had told it, and the owner where a document tool had', async () => {
    const refused = { chatId: 'chat', displayTitle: 'Lamp.json', filePath: 'Inventory/Lamp.json', mountPoint: 'vault-ada' }
    await writer.postLibrarianEditRefusedAnnouncement({ ...refused, toldRoom: true })
    expect(posted().targetParticipantIds).toBeNull()
    expect(filterWhisperMessages([posted()], 'seat-cora')).toHaveLength(1)
  })

  it.each([['characters', 'findHoldersOfStores'], ['docMountPoints', 'readEvery']] as const)('is not posted when it cannot be said whose the vault is: %s.%s', async (repository, method) => {
    repos.failReads(repository, method as never)
    expect(await write()).toBeNull()
    expect(repos.mocks.chats.addMessage).not.toHaveBeenCalled()
  })
})

it('a note about any other store stays public', async () => {
  await write({ mountPoint: 'Novel', uri: 'qtap://Novel/Brother.md' })
  expect(posted().targetParticipantIds).toBeNull()
  await write({ scope: 'project', mountPoint: null, uri: 'qtap://project/Brother.md' })
  expect(posted().targetParticipantIds).toBeNull()
})

describe('a note an older version posted to everyone', () => {
  const old = (content: string, over = {}) => ({
    role: 'ASSISTANT', participantId: null, targetParticipantIds: null, systemSender: 'librarian', systemKind: 'created-by-character', content, ...over,
  })

  it.each(['', ' (2)'])('is kept from every seat when it names a vault%s', (suffix) => {
    const params = { ...inVault, mountPoint: ADA_VAULT + suffix, displayTitle: 'Brother.md', uri: 'qtap://project/x', origin: byAda, change: { kind: 'created' as const, body: SECRET } }
    for (const text of [writer.buildWriteContent(params), writer.buildWriteOpaqueContent(params)]) {
      expect(filterWhisperMessages([old(text)], 'seat-cora')).toEqual([])
    }
  })

  it('leaves a note whose document only mentions a vault, an attached file, and what others say', () => {
    const project = writer.buildWriteContent({ chatId: 'chat', displayTitle: 'Index.md', uri: 'qtap://project/Index.md', scope: 'project', origin: byAda, change: { kind: 'created', body: `See ${uri}` } })
    const rows = [
      old(project),
      old(`The Librarian shows "a" from "${ADA_VAULT}"`, { systemKind: 'attached' }),
      old(`See ${uri}`, { systemSender: null, participantId: 'seat-ada' }),
    ]
    expect(filterWhisperMessages(rows, 'seat-cora')).toEqual(rows)
  })
})
