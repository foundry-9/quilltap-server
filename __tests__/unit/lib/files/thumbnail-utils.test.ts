/**
 * The thumbnail cache follows a file's bytes, not only its link id (#902).
 *
 * A file overwritten in place (a forced store upload, a sync, an edit on disk)
 * keeps its link id. The cache key used to be the id and size alone, so the
 * old picture's thumbnail went on being served. Real sharp, over an in-memory
 * stand-in for the `files/` directory.
 */
import sharp from 'sharp'

const mockStored = new Map<string, Buffer>()
jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: {
    readRaw: jest.fn(async (key: string) => mockStored.get(key) ?? null),
    uploadRaw: jest.fn(async ({ storageKey, content }: { storageKey: string; content: Buffer }) => {
      mockStored.set(storageKey, content)
    }),
    deleteRaw: jest.fn(async (key: string) => { mockStored.delete(key) }),
  },
}))

import {
  buildThumbnailStorageKey,
  cleanupThumbnails,
  generateThumbnail,
  parseThumbnailStorageKey,
} from '@/lib/files/thumbnail-utils'

const LINK = '11111111-1111-4111-8111-111111111111'
const SHA_RED = 'a'.repeat(64)
const SHA_BLUE = 'b'.repeat(64)

const flat = (r: number, g: number, b: number) =>
  sharp({ create: { width: 40, height: 40, channels: 3, background: { r, g, b } } }).png().toBuffer()
const red = () => flat(220, 20, 20)
const blue = () => flat(20, 20, 220)

/** Which of the two pictures a thumbnail shows. */
async function shows(image: Buffer): Promise<'red' | 'blue'> {
  const { data } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  return data[0] > data[2] ? 'red' : 'blue'
}

beforeEach(() => {
  mockStored.clear()
})

describe('generateThumbnail', () => {
  it('shows the new picture after the file is overwritten under the same link id', async () => {
    const before = await generateThumbnail({ id: LINK, sha256: SHA_RED, read: red }, 100)
    expect(await shows(before.buffer)).toBe('red')

    const after = await generateThumbnail({ id: LINK, sha256: SHA_BLUE, read: blue }, 100)
    expect(after.fromCache).toBe(false)
    expect(await shows(after.buffer)).toBe('blue')
  })

  it('serves unchanged content from the cache without reading the original', async () => {
    await generateThumbnail({ id: LINK, sha256: SHA_RED, read: red }, 100)
    const read = jest.fn(red)

    const again = await generateThumbnail({ id: LINK, sha256: SHA_RED, read }, 100)

    expect(again.fromCache).toBe(true)
    expect(read).not.toHaveBeenCalled()
  })

  it('caches nothing for content with no hash', async () => {
    await generateThumbnail({ id: LINK, sha256: '', read: red }, 100)
    const after = await generateThumbnail({ id: LINK, sha256: '', read: blue }, 100)

    expect(await shows(after.buffer)).toBe('blue')
    expect(mockStored.size).toBe(0)
  })
})

describe('thumbnail storage keys', () => {
  it('round-trip the link id, size and content hash', () => {
    const key = buildThumbnailStorageKey(LINK, 150, SHA_RED)!
    expect(key).toBe(`_thumbnails/${LINK}_150_${'a'.repeat(16)}.webp`)
    expect(parseThumbnailStorageKey(key)).toEqual({ linkId: LINK, size: 150, contentHash: 'a'.repeat(16) })
  })

  it('still parse in the older shape, with no hash', () => {
    expect(parseThumbnailStorageKey(`_thumbnails/${LINK}_150.webp`)).toEqual({ linkId: LINK, size: 150, contentHash: null })
  })

  it('are null for a name of neither shape', () => {
    expect(parseThumbnailStorageKey('_thumbnails/not-a-uuid.webp')).toBeNull()
    expect(parseThumbnailStorageKey(`_thumbnails/${LINK}_150_xyz.webp`)).toBeNull()
  })
})

it('cleanupThumbnails removes the thumbnails cached for the file\'s content', async () => {
  await generateThumbnail({ id: LINK, sha256: SHA_RED, read: red }, 150)
  await generateThumbnail({ id: LINK, sha256: SHA_RED, read: red }, 300)
  expect(mockStored.size).toBe(2)

  await cleanupThumbnails(LINK, SHA_RED)

  expect(mockStored.size).toBe(0)
})
