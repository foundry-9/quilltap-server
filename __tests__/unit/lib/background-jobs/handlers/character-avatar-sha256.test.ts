/**
 * Regression test for the SHA-256 recorded by the character-avatar generation
 * handler.
 *
 * The invariant under test (the same "hash the bytes you actually store" rule
 * the mount-store content-hash chokepoint enforces): the row must carry the
 * hash the vault bridge reports for the bytes it kept — not the raw provider
 * bytes, and not the handler's own WebP conversion, which the bridge may
 * re-encode again. A row hashing bytes that exist nowhere matches no vault copy;
 * the stale-chat sweep deleted a default avatar that way.
 * `createGeneratedFileRow` reads the hash from `StoredImageBytes`.
 *
 * Several collaborators are already mocked in jest.setup.ts (file storage
 * manager, character-vault bridge, lantern-store bridge, LLM logging,
 * tag inheritance). We mock the remaining pipeline pieces here with bare
 * jest.fn()s and set their behaviour in beforeEach, and drive the full handler
 * with dangerous-content scanning OFF so it takes the straight
 * generate → convert → hash → save path into the character vault.
 *
 * Mock style matches the other handler suites in this directory: subject imports
 * first, jest.mock() (with bare factories) after, behaviour wired in beforeEach.
 */

import { createHash } from 'node:crypto'
import { handleCharacterAvatarGeneration } from '@/lib/background-jobs/handlers/character-avatar'
import { getRepositories } from '@/lib/repositories/factory'
import { createImageProvider } from '@/lib/llm/plugin-factory'
import { convertToWebP } from '@/lib/files/webp-conversion'
import { buildCharacterAvatarPrompt } from '@/lib/image-gen/avatar-prompt'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { writeCharacterAvatarToVault } from '@/lib/file-storage/character-vault-bridge'
import { resolveImageProviderForDangerousContent } from '@/lib/services/dangerous-content/provider-routing.service'
import { deriveAvatarCacheKey, lookupCachedAvatar } from '@/lib/image-gen/avatar-cache'
import { postLanternImageNotification } from '@/lib/services/lantern-notifications/writer'

jest.mock('@/lib/logger', () => {
  const makeLogger = () => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  })
  return { logger: makeLogger() }
})

jest.mock('@/lib/image-gen/avatar-prompt', () => ({
  buildCharacterAvatarPrompt: jest.fn(),
}))

jest.mock('@/lib/concierge/resolver', () => ({
  resolveConciergeSettings: jest.fn(),
}))

jest.mock('@/lib/services/dangerous-content/provider-routing.service', () => ({
  resolveImageProviderForDangerousContent: jest.fn(),
}))

jest.mock('@/lib/image-gen/avatar-cache', () => ({
  deriveAvatarCacheKey: jest.fn(),
  lookupCachedAvatar: jest.fn(),
}))

jest.mock('@/lib/llm/plugin-factory', () => ({
  createImageProvider: jest.fn(),
}))

jest.mock('@/lib/files/webp-conversion', () => ({
  convertToWebP: jest.fn(),
}))

jest.mock('@/lib/services/lantern-notifications/writer', () => ({
  postLanternImageNotification: jest.fn().mockResolvedValue(undefined),
}))

// A cached roll is bound by its own link: the one its row records here.
jest.mock('@/lib/files/stored-file-ref', () => ({
  linkIdForFileRow: jest.fn(async (row: { mountLinkId?: string | null }) => row.mountLinkId ?? null),
  // A cached roll keyed on disk is the row itself (no store holds it).
  findUnstoredLegacyRow: jest.fn(async (id: string) => ({ id, storageKey: `${id}/roll.webp` })),
}))

const USER = 'user-1'
const CHAT_ID = 'chat-1'
const CHARACTER_ID = 'char-1'

// Distinct raw vs converted bytes so the test proves the hash is taken of the
// converted (stored) bytes, not the raw provider bytes.
const RAW_PROVIDER_BYTES = Buffer.from('raw png bytes from provider')
const CONVERTED_WEBP_BYTES = Buffer.from('converted webp bytes — different from raw')
// What the bridge reports having kept: it may re-encode after the handler's
// own conversion, so this differs from either buffer's hash.
const STORED_SHA = 'b'.repeat(64)

const filesCreate = jest.fn()

const mockGetRepositories = jest.mocked(getRepositories)
const mockCreateImageProvider = jest.mocked(createImageProvider)
const mockConvertToWebP = jest.mocked(convertToWebP)
const mockBuildPrompt = jest.mocked(buildCharacterAvatarPrompt)
const mockResolveDanger = jest.mocked(resolveConciergeSettings)
const mockWriteVault = jest.mocked(writeCharacterAvatarToVault)

function makeJob() {
  return {
    id: 'job-1',
    userId: USER,
    payload: {
      chatId: CHAT_ID,
      characterId: CHARACTER_ID,
      imageProfileId: 'profile-1',
      equippedSlotsOverride: {}, // truthy → skips getEquippedOutfitForCharacter
    },
  } as any
}

const avatarTimelineRecord = jest.fn().mockResolvedValue({ kind: 'appended', baseline: true })
const chatsUpdate = jest.fn().mockResolvedValue(undefined)
const setCharacterAvatar = jest.fn().mockResolvedValue(true)
const mockLookupCachedAvatar = jest.mocked(lookupCachedAvatar)

beforeEach(() => {
  jest.clearAllMocks()

  filesCreate.mockResolvedValue({ id: 'file-1' })
  jest.mocked(deriveAvatarCacheKey).mockReturnValue('cache-key-1')
  mockLookupCachedAvatar.mockResolvedValue(null)

  mockGetRepositories.mockReturnValue({
    chats: {
      findById: jest.fn().mockResolvedValue({
        id: CHAT_ID,
        projectId: null, // → routes the avatar into the character vault
        characterAvatars: {},
        messageCount: 0,
        title: 'A Chat',
        participants: [
          { id: 'p-tess', type: 'CHARACTER', characterId: CHARACTER_ID, status: 'active', controlledBy: 'llm', displayOrder: 0 },
        ],
      }),
      getEquippedOutfitForCharacter: jest.fn().mockResolvedValue({}),
      update: chatsUpdate,
      setCharacterAvatar,
    },
    avatarTimeline: { record: avatarTimelineRecord },
    characters: {
      findById: jest.fn().mockResolvedValue({
        id: CHARACTER_ID,
        name: 'Tess',
        pronouns: null,
        avatarOverrides: [],
      }),
      findByIds: jest.fn().mockResolvedValue([
        { id: CHARACTER_ID, name: 'Tess', pronouns: null, avatarOverrides: [] },
      ]),
      update: jest.fn().mockResolvedValue(undefined),
    },
    imageProfiles: {
      findById: jest.fn().mockResolvedValue({
        id: 'profile-1',
        apiKeyId: 'key-1',
        modelName: 'image-model',
        provider: 'openai',
        name: 'Default Image Profile',
      }),
    },
    connections: {
      findApiKeyById: jest.fn().mockResolvedValue({ key_value: 'sk-test' }),
    },
    folders: {
      findByPath: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(undefined),
    },
    files: {
      create: filesCreate,
    },
  } as any)

  mockBuildPrompt.mockResolvedValue({
    prompt: 'a 3/4 portrait of Tess',
    hasAppearance: true,
    leafCounts: {},
  } as any)

  // Dangerous-content scanning OFF → the entire classifier block is skipped.
  mockResolveDanger.mockReturnValue({ onDuty: false, state: 'moderated', failoverAllowed: false, routeDirect: false, preScreen: { enabled: false, threshold: 0.7, scanTextChat: false, scanImagePrompts: false, scanImageGeneration: false, customClassificationPrompt: null }, summaryClassification: false, autoSwitchAfterRefusals: 0, desk: { textProfileId: null, imageProfileId: null, visionProfileId: null, imagePromptProfileId: null }, display: { mode: 'SHOW', showWarningBadges: false }, newChatsStartAs: 'moderated', source: 'off-duty' } as any)

  mockCreateImageProvider.mockReturnValue({
    generateImage: jest.fn().mockResolvedValue({
      images: [
        { b64Json: RAW_PROVIDER_BYTES.toString('base64'), mimeType: 'image/png', revisedPrompt: null },
      ],
    }),
  } as any)

  mockConvertToWebP.mockResolvedValue({
    buffer: CONVERTED_WEBP_BYTES,
    mimeType: 'image/webp',
    filename: 'avatar_Tess.webp',
    wasConverted: true,
  } as any)

  // The vault writer's own returned sha is intentionally NOT what the file record
  // uses — the handler records its own hash of the converted bytes.
  mockWriteVault.mockResolvedValue({
    storageKey: 'mount-blob:mock-vault:blob-1',
    mountPointId: 'mock-vault',
    blobId: 'blob-1',
    linkId: 'link-1',
    relativePath: 'images/avatar.webp',
    storedMimeType: 'image/webp',
    sizeBytes: CONVERTED_WEBP_BYTES.length,
    sha256: STORED_SHA,
  } as any)
})

describe('character-avatar handler — sha256 of stored bytes', () => {
  it('records the sha256 the vault reported, not the raw or handler-converted bytes', async () => {
    await handleCharacterAvatarGeneration(makeJob())

    expect(filesCreate).toHaveBeenCalledTimes(1)
    const arg = filesCreate.mock.calls[0][0] as { sha256: string; source: string; category: string }

    const expectedConverted = createHash('sha256').update(new Uint8Array(CONVERTED_WEBP_BYTES)).digest('hex')
    const rawHash = createHash('sha256').update(new Uint8Array(RAW_PROVIDER_BYTES)).digest('hex')

    expect(arg.sha256).toBe(STORED_SHA)
    expect(arg.sha256).not.toBe(expectedConverted)
    expect(arg.sha256).not.toBe(rawHash)
    expect(arg.source).toBe('GENERATED')
    expect(arg.category).toBe('IMAGE')
  })

  it('hands the converted bytes to the vault writer', async () => {
    await handleCharacterAvatarGeneration(makeJob())

    expect(mockWriteVault).toHaveBeenCalledTimes(1)
    const vaultArg = mockWriteVault.mock.calls[0][0] as { content: Buffer }
    // The bytes stored in the vault are exactly the bytes whose hash was recorded.
    expect(Buffer.compare(vaultArg.content, CONVERTED_WEBP_BYTES)).toBe(0)
  })
})

describe('character-avatar handler — orientation + measured dimensions', () => {
  it('stores the measured dimensions from the converted buffer, not a hard-coded portrait size', async () => {
    mockConvertToWebP.mockResolvedValue({
      buffer: CONVERTED_WEBP_BYTES,
      mimeType: 'image/webp',
      filename: 'avatar_Tess.webp',
      wasConverted: true,
      width: 768,
      height: 1024,
    } as any)

    await handleCharacterAvatarGeneration(makeJob())

    const arg = filesCreate.mock.calls[0][0] as { width: number | null; height: number | null }
    expect(arg.width).toBe(768)
    expect(arg.height).toBe(1024)
    // The old hard-coded 1024x1792 must be gone.
    expect(arg.height).not.toBe(1792)
  })

  it('records null dimensions when the converter could not measure them', async () => {
    // beforeEach's convertToWebP mock returns no width/height.
    await handleCharacterAvatarGeneration(makeJob())

    const arg = filesCreate.mock.calls[0][0] as { width: number | null; height: number | null }
    expect(arg.width ?? null).toBeNull()
    expect(arg.height ?? null).toBeNull()
  })

  it('requests portrait orientation (no hard-coded size) and appends the portrait hint when the provider is unknown to the registry', async () => {
    await handleCharacterAvatarGeneration(makeJob())

    const providerInstance = mockCreateImageProvider.mock.results[0].value as { generateImage: jest.Mock }
    const genArg = providerInstance.generateImage.mock.calls[0][0] as { prompt: string; size?: string }

    // No registry plugin in the unit env → host fallback (prompt hint, no size).
    expect(genArg.size).toBeUndefined()
    expect(genArg.prompt).toMatch(/portrait/i)
  })

  it('sends an Unmoderated chat straight to the uncensored desk before the call', async () => {
    const desk = { id: 'desk-1', apiKeyId: 'key-2', modelName: 'desk-model', provider: 'grok', name: 'Kestrel Studio' }
    mockResolveDanger.mockReturnValue({
      onDuty: true, state: 'unmoderated', failoverAllowed: true, routeDirect: true,
      preScreen: { enabled: false, threshold: 1, scanTextChat: false, scanImagePrompts: false, scanImageGeneration: false, customClassificationPrompt: null },
      summaryClassification: false, autoSwitchAfterRefusals: 0,
      desk: { textProfileId: null, imageProfileId: 'desk-1', visionProfileId: null, imagePromptProfileId: null },
      display: { mode: 'SHOW', showWarningBadges: false }, newChatsStartAs: 'moderated', source: 'chat-unmoderated',
    } as any)
    jest.mocked(resolveImageProviderForDangerousContent).mockResolvedValue({
      rerouted: true, imageProfile: desk, apiKey: 'sk-desk',
    } as any)

    await handleCharacterAvatarGeneration(makeJob())

    expect(mockCreateImageProvider).toHaveBeenCalledTimes(1)
    expect(mockCreateImageProvider).toHaveBeenCalledWith('grok')
    const providerInstance = mockCreateImageProvider.mock.results[0].value as { generateImage: jest.Mock }
    expect(providerInstance.generateImage.mock.calls[0][1]).toBe('sk-desk')
  })
})

describe('character-avatar handler — Salon avatar timeline', () => {
  it('records the freshly drawn avatar as a generated timeline entry', async () => {
    await handleCharacterAvatarGeneration(makeJob())

    expect(avatarTimelineRecord).toHaveBeenCalledTimes(1)
    expect(avatarTimelineRecord).toHaveBeenCalledWith({
      chatId: CHAT_ID,
      characterId: CHARACTER_ID,
      imageId: expect.any(String),
      source: 'generated',
      priorImageId: null,
    })
  })
})

describe('character-avatar handler — refresh held for the next turn', () => {
  function heldJob() {
    const job = makeJob()
    job.payload.awaitingTurn = true
    return job
  }

  it('skips a held refresh when the chat stopped auto-updating avatars while it waited', async () => {
    await handleCharacterAvatarGeneration(heldJob())

    expect(mockCreateImageProvider).not.toHaveBeenCalled()
    expect(avatarTimelineRecord).not.toHaveBeenCalled()
  })

  it('draws a held refresh when the chat still auto-updates avatars', async () => {
    const repos = mockGetRepositories() as any
    repos.chats.findById.mockResolvedValue({
      id: CHAT_ID,
      projectId: null,
      characterAvatars: {},
      messageCount: 0,
      title: 'A Chat',
      avatarGenerationEnabled: true,
      participants: [],
    })

    await handleCharacterAvatarGeneration(heldJob())

    expect(avatarTimelineRecord).toHaveBeenCalledTimes(1)
  })
})

describe('character-avatar handler — the room view of the seat', () => {
  it('draws the seat holding the character as the room sees it, the outfit keyed by the real character', async () => {
    await handleCharacterAvatarGeneration(makeJob())

    expect(mockBuildPrompt).toHaveBeenCalledTimes(1)
    const [, figure] = mockBuildPrompt.mock.calls[0]
    expect(figure.characterId).toBe(CHARACTER_ID)
    expect(figure.outward).toEqual(expect.objectContaining({ name: 'Tess', knownCharacterId: CHARACTER_ID }))
  })
})

describe('character-avatar handler — binding the chat avatar', () => {
  it('binds only its own character key, never the whole characterAvatars map', async () => {
    // Two avatar jobs for one chat read the same snapshot; a whole-map write
    // from each dropped the other's binding when the later one committed.
    const repos = mockGetRepositories() as any
    repos.chats.findById.mockResolvedValue({
      id: CHAT_ID,
      projectId: null,
      characterAvatars: { 'char-other': { imageId: 'stale-snapshot', generatedAt: 'x', afterMessageCount: 0 } },
      messageCount: 7,
      title: 'A Chat',
      participants: [],
    })

    await handleCharacterAvatarGeneration(makeJob())

    expect(setCharacterAvatar).toHaveBeenCalledTimes(1)
    // The chat binds the link the vault write created, never the row id
    // (refactor 4.17, Phase 3).
    expect(setCharacterAvatar).toHaveBeenCalledWith(CHAT_ID, CHARACTER_ID, {
      imageId: 'link-1',
      generatedAt: expect.any(String),
      afterMessageCount: 7,
    })
    for (const call of chatsUpdate.mock.calls) {
      expect(call[1]).not.toHaveProperty('characterAvatars')
    }
  })

  it('binds the link the vault write created everywhere the avatar is bound, and the notice carries it', async () => {
    const repos = mockGetRepositories() as any

    await handleCharacterAvatarGeneration(makeJob())

    const [created, options] = filesCreate.mock.calls[0] as [Record<string, unknown>, { id: string }]
    expect(created.mountLinkId).toBe('link-1')
    expect(options.id).not.toBe('link-1')
    expect(avatarTimelineRecord).toHaveBeenCalledWith(expect.objectContaining({ imageId: 'link-1' }))
    expect(repos.characters.update).toHaveBeenCalledWith(CHARACTER_ID, {
      avatarOverrides: [{ chatId: CHAT_ID, imageId: 'link-1' }],
    })
    expect(jest.mocked(postLanternImageNotification)).toHaveBeenCalledWith(expect.objectContaining({ linkId: 'link-1' }))
  })

  it('binds a cached avatar through the same one-key write, by the roll\'s own link', async () => {
    mockLookupCachedAvatar.mockResolvedValue({ id: 'cached-file', mountLinkId: 'cached-link' } as any)

    await handleCharacterAvatarGeneration(makeJob())

    expect(mockCreateImageProvider).not.toHaveBeenCalled()
    expect(setCharacterAvatar).toHaveBeenCalledWith(CHAT_ID, CHARACTER_ID, expect.objectContaining({ imageId: 'cached-link' }))
    expect(avatarTimelineRecord).toHaveBeenCalledWith(expect.objectContaining({ imageId: 'cached-link', source: 'cache' }))
    expect(chatsUpdate).not.toHaveBeenCalled()
  })

  it('draws again when no link holds a cached mount-blob roll\'s bytes', async () => {
    mockLookupCachedAvatar.mockResolvedValue({ id: 'cached-file', mountLinkId: null, storageKey: 'mount-blob:mp:blob-gone' } as any)

    await handleCharacterAvatarGeneration(makeJob())

    expect(mockCreateImageProvider).toHaveBeenCalled()
    expect(setCharacterAvatar).toHaveBeenCalledWith(CHAT_ID, CHARACTER_ID, expect.objectContaining({ imageId: 'link-1' }))
  })
})

describe('character-avatar handler — a disk-keyed cached roll (Phase 5)', () => {
  it('is a miss: a chat binds a link id and nothing else, so the roll is drawn again', async () => {
    mockLookupCachedAvatar.mockResolvedValue({ id: 'disk-roll', mountLinkId: null, storageKey: 'disk-roll/roll.webp' } as any)

    await handleCharacterAvatarGeneration(makeJob())

    expect(mockCreateImageProvider).toHaveBeenCalled()
    expect(setCharacterAvatar).toHaveBeenCalledWith(CHAT_ID, CHARACTER_ID, expect.objectContaining({ imageId: 'link-1' }))
    expect(setCharacterAvatar).not.toHaveBeenCalledWith(CHAT_ID, CHARACTER_ID, expect.objectContaining({ imageId: 'disk-roll' }))
  })
})

describe('character-avatar handler — the cache and the Concierge', () => {
  const lockedPolicy = {
    onDuty: true, state: 'locked', failoverAllowed: false, routeDirect: false,
    preScreen: { enabled: false, threshold: 1, scanTextChat: false, scanImagePrompts: false, scanImageGeneration: false, customClassificationPrompt: null },
    summaryClassification: false, autoSwitchAfterRefusals: 0,
    desk: { textProfileId: null, imageProfileId: null, visionProfileId: null, imagePromptProfileId: null },
    display: { mode: 'SHOW', showWarningBadges: false }, newChatsStartAs: 'moderated', source: 'chat-locked',
  }

  it('asks a Locked chat\'s cache lookup to skip uncensored portraits', async () => {
    mockResolveDanger.mockReturnValue(lockedPolicy as any)

    await handleCharacterAvatarGeneration(makeJob())

    expect(mockLookupCachedAvatar).toHaveBeenCalledWith(expect.anything(), 'cache-key-1', CHARACTER_ID, { allowUncensored: false })
  })

  it('lets a Locked chat whose own profile is uncensored reuse an uncensored portrait', async () => {
    mockResolveDanger.mockReturnValue(lockedPolicy as any)
    const repos = mockGetRepositories() as any
    repos.imageProfiles.findById.mockResolvedValue({
      id: 'profile-1', apiKeyId: 'key-1', modelName: 'image-model', provider: 'openai',
      name: 'Default Image Profile', isDangerousCompatible: true,
    })

    await handleCharacterAvatarGeneration(makeJob())

    expect(mockLookupCachedAvatar).toHaveBeenCalledWith(expect.anything(), 'cache-key-1', CHARACTER_ID, { allowUncensored: true })
  })

  it('lets a Moderated chat with failover reuse an uncensored portrait', async () => {
    mockResolveDanger.mockReturnValue({ ...lockedPolicy, state: 'moderated', failoverAllowed: true, source: 'global' } as any)

    await handleCharacterAvatarGeneration(makeJob())

    expect(mockLookupCachedAvatar).toHaveBeenCalledWith(expect.anything(), 'cache-key-1', CHARACTER_ID, { allowUncensored: true })
  })
})

describe('character-avatar handler — link meta beside the link (refactor 4.17 Phase 7)', () => {
  it('passes the vault writer the picture\'s meta and subjects, the same record the row keeps', async () => {
    mockConvertToWebP.mockResolvedValue({
      buffer: CONVERTED_WEBP_BYTES,
      mimeType: 'image/webp',
      filename: 'avatar_Tess.webp',
      wasConverted: true,
      width: 768,
      height: 1024,
    } as any)

    await handleCharacterAvatarGeneration(makeJob())

    expect(mockWriteVault).toHaveBeenCalledTimes(1)
    const vaultArg = mockWriteVault.mock.calls[0][0] as { meta?: Record<string, unknown>; subjects?: string[] }
    const row = filesCreate.mock.calls[0][0] as Record<string, unknown>

    expect(vaultArg.meta).toEqual(expect.objectContaining({
      category: 'IMAGE',
      source: 'GENERATED',
      width: 768,
      height: 1024,
      generationPrompt: 'a 3/4 portrait of Tess',
      generationModel: 'image-model',
      generationKey: 'cache-key-1',
      tags: [CHARACTER_ID],
    }))
    expect(vaultArg.meta).toHaveProperty('generationModeration')
    // The link and the row agree on the moderation record.
    expect(vaultArg.meta!.generationModeration).toEqual(row.generationModeration ?? null)
    expect(vaultArg.subjects).toEqual([CHAT_ID, CHARACTER_ID])
    expect(row.linkedTo).toEqual(vaultArg.subjects)
  })
})
