/**
 * Wardrobe pictures, item-family pictures and the avatar preview, and the
 * profile's API key (profile-kernel spec §5.8).
 *
 * Each takes the profile its resolver chose and reads the key it sends. For
 * a provider that needs a key — every bundled image provider — each answers
 * as it always has: no key, or a key whose row is gone or empty, is the
 * site's "no profile" error (the preview's two 400s); a provider no installed
 * plugin answers to gets past the key step. A plugin whose image provider
 * needs no key gets past the key step without one.
 *
 * "Past the key step" is observed as the site's next call, made to throw a
 * marker.
 */

import { generateWardrobeItemImage, NoWardrobeImageProfileError } from '@/lib/wardrobe/item-image-generation'
import { createItemImages, type ItemImageLocation } from '@/lib/mount-index/item-family-images'
import { handlePreviewAvatarAction } from '@/lib/wardrobe/routes/preview-avatar'
import { resolveAvatarImageProfile, resolveWardrobeImageProfile } from '@/lib/image-gen/profile-resolution'
import { buildWardrobeItemImagePrompt } from '@/lib/wardrobe/item-image-prompt'
import { resolveAesthetic } from '@/lib/image-gen/aesthetic'
// The real registry, filled with made-up plugins below.
import { providerRegistry } from '@/lib/plugins/provider-registry'

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/image-gen/profile-resolution', () => ({
  resolveWardrobeImageProfile: jest.fn(),
  resolveAvatarImageProfile: jest.fn(),
}))
jest.mock('@/lib/wardrobe/item-image-prompt', () => ({
  buildWardrobeItemImagePrompt: jest.fn(),
}))
jest.mock('@/lib/image-gen/aesthetic', () => ({
  resolveAesthetic: jest.fn(),
  getProjectOfficialMountPointId: jest.fn(async () => null),
}))
jest.mock('@/lib/background-jobs/activity-registry', () => ({
  trackActivity: (_kind: string, fn: () => unknown) => fn(),
}))

const PAST_KEY_STEP = 'marker: past the key step'

function imagePlugin(providerName: string, requiresApiKey: boolean) {
  return {
    metadata: { providerName, displayName: providerName },
    config: { requiresApiKey, requiresBaseUrl: false },
    image: { createProvider: () => ({ supportedModels: [] }) },
  } as any
}

function reposWith(keyRow: { key_value: string } | null) {
  return {
    connections: { findApiKeyById: jest.fn(async () => keyRow) },
    characters: { findById: jest.fn(async () => ({ id: 'char-1', name: 'Wren Halloway' })) },
  } as any
}

const profileFor = (provider: string, apiKeyId: string | null) =>
  ({ id: 'profile-1', name: 'Studio', provider, modelName: 'paint-1', apiKeyId })

// --- wardrobe item pictures ---------------------------------------------------

const garmentHome = {
  scope: 'general' as const,
  characterId: null,
  item: { id: 'item-1', title: 'Opera coat', componentItemIds: [] },
  containerItems: [],
  resolveMount: jest.fn(async () => 'mp-1'),
} as any

const wardrobePicture = (repos: unknown) =>
  generateWardrobeItemImage(repos as any, { userId: 'user-1', home: garmentHome, containerId: null })

// --- item-family pictures ------------------------------------------------------

type Rec = { id: string }
const toyImages = createItemImages<Rec, Rec, ItemImageLocation<Rec>>({
  kind: 'inventory',
  imagesFolder: 'Toys/images',
  tags: { images: '[ToyImages]', generation: '[ToyImage]' },
  noun: 'toy',
  idKey: 'toyId',
  describe: (item) => `Toy ${item.id}`,
  logType: 'INVENTORY_ITEM_IMAGE',
  buildPrompt: () => { throw new Error(PAST_KEY_STEP) },
  noProfileMessage: 'No profile for toys',
  errorNames: { noProfile: 'NoToyImageProfileError', generation: 'ToyImageGenerationError' },
  parentOf: () => null,
  resolveLocation: async () => null,
  find: async (_location, id) => ({ id }),
  resolveItem: async (_repos, _location, record) => record,
})

const toyHome = {
  location: { scope: 'general', id: null, characterId: null, writableMountPointId: jest.fn(async () => 'mp-1'), update: jest.fn() },
  record: { id: 't1' },
  item: { id: 't1' },
} as any

const toyPicture = (repos: unknown) => toyImages.generate(repos as any, { userId: 'user-1', home: toyHome })

// --- the avatar preview --------------------------------------------------------

const previewRequest = () => ({
  json: async () => ({ characterId: 'char-1', equippedSlots: {} }),
}) as any

async function preview(repos: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await handlePreviewAvatarAction(previewRequest(), { repos, user: { id: 'user-1' } } as any)
  return { status: response.status, body: await response.json() }
}

beforeEach(async () => {
  jest.clearAllMocks()
  await providerRegistry.initialize([imagePlugin('ACME_PAINT', true), imagePlugin('EASEL', false)])
  jest.mocked(buildWardrobeItemImagePrompt).mockImplementation(async () => { throw new Error(PAST_KEY_STEP) })
  jest.mocked(resolveAesthetic).mockImplementation(async () => { throw new Error(PAST_KEY_STEP) })
})

function choose(profile: ReturnType<typeof profileFor> | null) {
  jest.mocked(resolveWardrobeImageProfile).mockResolvedValue(profile as never)
  jest.mocked(resolveAvatarImageProfile).mockResolvedValue(profile as never)
}

describe('a provider that needs a key', () => {
  it('no key on the profile: each site\'s "no profile" answer', async () => {
    choose(profileFor('ACME_PAINT', null))
    const repos = reposWith(null)
    await expect(wardrobePicture(repos)).rejects.toBeInstanceOf(NoWardrobeImageProfileError)
    await expect(toyPicture(repos)).rejects.toBeInstanceOf(toyImages.NoProfileError)
    await expect(preview(repos)).resolves.toMatchObject({
      status: 400,
      body: { error: 'No image profile is configured. Set one in Settings → Images before generating avatars.' },
    })
    expect(repos.connections.findApiKeyById).not.toHaveBeenCalled()
  })

  it('a key whose row is gone or empty: the same, and the preview\'s missing-key 400', async () => {
    choose(profileFor('ACME_PAINT', 'key-1'))
    for (const row of [null, { key_value: '' }]) {
      const repos = reposWith(row)
      await expect(wardrobePicture(repos)).rejects.toBeInstanceOf(NoWardrobeImageProfileError)
      await expect(toyPicture(repos)).rejects.toBeInstanceOf(toyImages.NoProfileError)
      await expect(preview(repos)).resolves.toMatchObject({
        status: 400,
        body: { error: 'API key for image profile is missing or invalid' },
      })
    }
  })

  it('no profile at all: the "no profile" answer', async () => {
    choose(null)
    const repos = reposWith(null)
    await expect(wardrobePicture(repos)).rejects.toBeInstanceOf(NoWardrobeImageProfileError)
    await expect(toyPicture(repos)).rejects.toBeInstanceOf(toyImages.NoProfileError)
    await expect(preview(repos)).resolves.toMatchObject({ status: 400 })
  })

  it('a stored key: past the key step', async () => {
    choose(profileFor('ACME_PAINT', 'key-1'))
    const repos = reposWith({ key_value: 'sk-invented-4' })
    await expect(wardrobePicture(repos)).rejects.toThrow(PAST_KEY_STEP)
    await expect(toyPicture(repos)).rejects.toThrow(PAST_KEY_STEP)
    await expect(preview(repos)).rejects.toThrow(PAST_KEY_STEP)
  })
})

describe('a provider no installed plugin answers to', () => {
  it('without a key: the "no profile" answer', async () => {
    choose(profileFor('GONE_PAINT', null))
    const repos = reposWith(null)
    await expect(wardrobePicture(repos)).rejects.toBeInstanceOf(NoWardrobeImageProfileError)
    await expect(toyPicture(repos)).rejects.toBeInstanceOf(toyImages.NoProfileError)
    await expect(preview(repos)).resolves.toMatchObject({ status: 400 })
  })

  it('with a key: past the key step', async () => {
    choose(profileFor('GONE_PAINT', 'key-1'))
    const repos = reposWith({ key_value: 'sk-invented-5' })
    await expect(wardrobePicture(repos)).rejects.toThrow(PAST_KEY_STEP)
    await expect(toyPicture(repos)).rejects.toThrow(PAST_KEY_STEP)
    await expect(preview(repos)).rejects.toThrow(PAST_KEY_STEP)
  })
})

describe('a plugin whose image provider needs no key', () => {
  it('gets past the key step without one', async () => {
    choose(profileFor('EASEL', null))
    const repos = reposWith(null)
    await expect(wardrobePicture(repos)).rejects.toThrow(PAST_KEY_STEP)
    await expect(toyPicture(repos)).rejects.toThrow(PAST_KEY_STEP)
    await expect(preview(repos)).rejects.toThrow(PAST_KEY_STEP)
    expect(repos.connections.findApiKeyById).not.toHaveBeenCalled()
  })
})
