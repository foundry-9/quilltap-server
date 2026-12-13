/**
 * The avatar preview writes its picture's meta and subjects beside the link
 * (refactor 4.17 Phase 7).
 *
 * `POST /api/v1/wardrobe?action=preview-avatar` draws one portrait and writes
 * it into the character's vault. The vault write carries the picture's whole
 * record — category IMAGE, source GENERATED, the prompt and model, the
 * moderation record — and the character as the link's one subject and tag
 * (never a chat: a preview is bound to none). Since refactor 4.17 Phase 8
 * part 2 there is no `files` row, and the album copy is filed by the link.
 *
 * Everything up to the vault write is mocked; the character-vault bridge is
 * the global mock from jest.setup.ts. Subject imports first, bare jest.mock
 * factories after, behaviour wired in beforeEach.
 */

import { handlePreviewAvatarAction } from '@/lib/wardrobe/routes/preview-avatar'
import { resolveAvatarImageProfile } from '@/lib/image-gen/profile-resolution'
import { resolveProfileApiKey } from '@/lib/profiles/resolve-api-key'
import { resolveAesthetic } from '@/lib/image-gen/aesthetic'
import { buildCharacterAvatarPrompt } from '@/lib/image-gen/avatar-prompt'
import { getInstanceSettings } from '@/lib/instance-settings'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { generateImageWithConciergeFailover } from '@/lib/services/dangerous-content/image-failover'
import { decodeProviderImage } from '@/lib/image-gen/image-attempt'
import { saveFileToCharacterGallery } from '@/lib/photos/character-gallery-service'
import { writeCharacterAvatarToVault } from '@/lib/file-storage/character-vault-bridge'

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/image-gen/profile-resolution', () => ({
  resolveAvatarImageProfile: jest.fn(),
}))
jest.mock('@/lib/profiles/resolve-api-key', () => ({
  resolveProfileApiKey: jest.fn(),
}))
jest.mock('@/lib/image-gen/aesthetic', () => ({
  resolveAesthetic: jest.fn(),
}))
jest.mock('@/lib/image-gen/avatar-prompt', () => ({
  buildCharacterAvatarPrompt: jest.fn(),
}))
jest.mock('@/lib/instance-settings', () => ({
  getInstanceSettings: jest.fn(),
}))
jest.mock('@/lib/concierge/resolver', () => ({
  resolveConciergeSettings: jest.fn(),
}))
jest.mock('@/lib/services/dangerous-content/image-failover', () => ({
  generateImageWithConciergeFailover: jest.fn(),
  getConciergeTrail: jest.fn(() => null),
}))
jest.mock('@/lib/image-gen/image-attempt', () => ({
  decodeProviderImage: jest.fn(),
  makeLoggedImageAttempt: jest.fn(() => jest.fn()),
}))
jest.mock('@/lib/photos/character-gallery-service', () => ({
  saveFileToCharacterGallery: jest.fn(),
}))
jest.mock('@/lib/background-jobs/activity-registry', () => ({
  trackActivity: (_kind: string, fn: () => unknown) => fn(),
}))

const CHARACTER_ID = '3c1d6a52-8f0e-4b8a-9d4e-2a7b5c9e1f30'
const PROFILE = { id: 'profile-1', name: 'Studio', provider: 'ACME_PAINT', modelName: 'paint-1', apiKeyId: 'key-1' }

const filesCreate = jest.fn()

function makeRepos() {
  return {
    characters: { findById: jest.fn(async () => ({ id: CHARACTER_ID, name: 'Wren Halloway' })) },
    files: { create: filesCreate },
  } as any
}

const previewRequest = () => ({
  json: async () => ({ characterId: CHARACTER_ID, equippedSlots: {} }),
}) as any

beforeEach(() => {
  jest.clearAllMocks()
  filesCreate.mockImplementation(async (data: Record<string, unknown>, opts: { id: string }) => ({ ...data, id: opts.id }))
  jest.mocked(resolveAvatarImageProfile).mockResolvedValue(PROFILE as never)
  jest.mocked(resolveProfileApiKey).mockResolvedValue({ ok: true, apiKey: 'sk-test' } as never)
  jest.mocked(resolveAesthetic).mockResolvedValue(null as never)
  jest.mocked(buildCharacterAvatarPrompt).mockResolvedValue({
    prompt: 'a portrait of Wren in an opera coat',
    hasAppearance: true,
    leafCounts: {},
  } as never)
  jest.mocked(getInstanceSettings).mockResolvedValue({} as never)
  jest.mocked(resolveConciergeSettings).mockReturnValue({ onDuty: false } as never)
  jest.mocked(generateImageWithConciergeFailover).mockResolvedValue({
    result: { images: [] },
    profile: PROFILE,
    apiKey: 'sk-test',
    rerouted: false,
    trail: [],
    moderation: 'moderated',
  } as never)
  jest.mocked(decodeProviderImage).mockResolvedValue({
    buffer: Buffer.from('webp'),
    mimeType: 'image/webp',
    filename: 'avatar_preview_Wren_Halloway_1.webp',
    width: 768,
    height: 1024,
    sha256: 'a'.repeat(64),
    revisedPrompt: null,
  })
  jest.mocked(saveFileToCharacterGallery).mockResolvedValue({ linkId: 'album-link' } as never)
})

describe('avatar preview — link meta beside the link (refactor 4.17 Phase 7)', () => {
  it('passes the vault writer the picture\'s meta and the character as its one subject', async () => {
    const response = await handlePreviewAvatarAction(previewRequest(), { repos: makeRepos(), user: { id: 'user-1' } } as any)

    expect(response.status).toBe(200)
    expect(writeCharacterAvatarToVault).toHaveBeenCalledTimes(1)
    expect(writeCharacterAvatarToVault).toHaveBeenCalledWith(expect.objectContaining({
      characterId: CHARACTER_ID,
      kind: 'history',
      meta: expect.objectContaining({
        category: 'IMAGE',
        source: 'GENERATED',
        width: 768,
        height: 1024,
        generationPrompt: 'a portrait of Wren in an opera coat',
        generationModel: 'paint-1',
        generationModeration: 'moderated',
        tags: [CHARACTER_ID],
      }),
      subjects: [CHARACTER_ID],
    }))
    // No `files` row; the album copy is made from the vault write's link.
    expect(filesCreate).not.toHaveBeenCalled()
    const written = await jest.mocked(writeCharacterAvatarToVault).mock.results[0].value as { linkId: string }
    expect(saveFileToCharacterGallery).toHaveBeenCalledWith(expect.objectContaining({ characterId: CHARACTER_ID, linkId: written.linkId }))
    expect(await response.json()).toEqual(expect.objectContaining({ fileId: written.linkId, albumLinkId: 'album-link' }))
  })

  it('records an understudy\'s moderation on the link when the Concierge rerouted the call', async () => {
    jest.mocked(generateImageWithConciergeFailover).mockResolvedValue({
      result: { images: [] },
      profile: { ...PROFILE, id: 'desk', modelName: 'desk-1' },
      apiKey: 'sk-desk',
      rerouted: true,
      trail: [],
      moderation: 'uncensored-routed',
    } as never)

    await handlePreviewAvatarAction(previewRequest(), { repos: makeRepos(), user: { id: 'user-1' } } as any)

    expect(writeCharacterAvatarToVault).toHaveBeenCalledWith(expect.objectContaining({
      meta: expect.objectContaining({ generationModel: 'desk-1', generationModeration: 'uncensored-routed' }),
    }))
  })
})
