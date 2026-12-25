/**
 * What a re-encode must keep of a picture: the way up a camera recorded for it
 * (an EXIF orientation, which the WebP does not carry, so it has to be applied
 * to the pixels) and every frame of an animation. Real sharp, on small
 * pictures made here.
 */
import sharp from 'sharp'

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { readRaw: jest.fn(async () => null), uploadRaw: jest.fn(async () => undefined) },
}))

import { transcodeToWebP } from '@/lib/mount-index/blob-transcode'
import { convertToWebP } from '@/lib/files/webp-conversion'
import { shrinkImageForLlmTransport } from '@/lib/files/llm-image-budget'
import { generateThumbnail } from '@/lib/files/thumbnail-utils'
import { uploadImage } from '@/lib/images'
import { getRepositories } from '@/lib/repositories/factory'
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge'

const RED = { r: 220, g: 20, b: 20 }
const BLUE = { r: 20, g: 20, b: 220 }

/** A landscape JPEG, red on its left half and blue on its right, tagged "turn clockwise". Upright, red is on top. */
async function sidewaysPhoto(width: number, height: number): Promise<Buffer> {
  const left = await sharp({ create: { width: width / 2, height, channels: 3, background: RED } }).png().toBuffer()
  return sharp({ create: { width, height, channels: 3, background: BLUE } })
    .composite([{ input: left, left: 0, top: 0 }])
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer()
}

/** An animated GIF of `frames` flat frames, 20 wide and 30 high. */
async function animatedGif(frames: number): Promise<Buffer> {
  const raw = Buffer.concat(Array.from({ length: frames }, (_, i) => Buffer.alloc(20 * 30 * 3, 10 + i * 90)))
  return sharp(raw, { raw: { width: 20, height: 30 * frames, channels: 3, pageHeight: 30 } } as never).gif().toBuffer()
}

/** Whether red is over blue: the photograph is the right way up. */
async function redOnTop(image: Buffer): Promise<boolean> {
  const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const at = (x: number, y: number) => data[(y * info.width + x) * info.channels]
  const mid = Math.floor(info.width / 2)
  return at(mid, Math.floor(info.height * 0.1)) > 150 && at(mid, Math.floor(info.height * 0.9)) < 100
}

const converters: Array<[string, (data: Buffer, mimeType: string) => Promise<Buffer>]> = [
  ['transcodeToWebP', async (data, mimeType) => (await transcodeToWebP(data, mimeType)).data],
  ['convertToWebP', async (data, mimeType) => (await convertToWebP(data, mimeType, 'picture.bin')).buffer],
]

describe.each(converters)('%s', (_name, convert) => {
  it('stores a photograph the right way up', async () => {
    const out = await convert(await sidewaysPhoto(400, 200), 'image/jpeg')
    const meta = await sharp(out).metadata()

    expect([meta.format, meta.width, meta.height, meta.orientation]).toEqual(['webp', 200, 400, undefined])
    expect(await redOnTop(out)).toBe(true)
  })

  it('leaves an untagged picture as it is', async () => {
    const plain = await sharp({ create: { width: 40, height: 20, channels: 3, background: RED } }).jpeg().toBuffer()
    const meta = await sharp(await convert(plain, 'image/jpeg')).metadata()
    expect([meta.width, meta.height]).toEqual([40, 20])
  })

  it('keeps every frame of an animated GIF', async () => {
    const meta = await sharp(await convert(await animatedGif(2), 'image/gif')).metadata()
    expect([meta.format, meta.pages, meta.width, meta.height]).toEqual(['webp', 2, 20, 30])
  })
})

it('convertToWebP measures the picture it stored: turned, and one frame high', async () => {
  const photo = await convertToWebP(await sidewaysPhoto(400, 200), 'image/jpeg', 'photo.jpg')
  expect([photo.width, photo.height]).toEqual([200, 400])

  const animation = await convertToWebP(await animatedGif(2), 'image/gif', 'loop.gif')
  expect([animation.filename, animation.width, animation.height]).toEqual(['loop.webp', 20, 30])
})

it('an uploaded photograph is recorded at the size it is stored', async () => {
  const link = {
    id: 'link', mountPointId: 'uploads', relativePath: 'images/photo.webp', fileName: 'photo.webp',
    originalFileName: 'photo.jpg', sha256: 'a'.repeat(64), fileSizeBytes: 10,
    createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
  }
  jest.mocked(getRepositories).mockReturnValue({
    docMountFileLinks: { findBySha256: async () => [], findByIdsWithContent: async () => [link] },
    docMountLinkMeta: { findByLinkIds: async () => new Map() },
  } as never)
  jest.mocked(writeUserUploadToMountStore).mockResolvedValue({ linkId: 'link' } as never)

  const photo = await sidewaysPhoto(400, 200)
  await uploadImage(new File([new Uint8Array(photo)], 'photo.jpg', { type: 'image/jpeg' }), 'user')

  const [input] = jest.mocked(writeUserUploadToMountStore).mock.calls[0] as unknown as [{ content: Buffer; meta: { width: number; height: number } }]
  const stored = await sharp(input.content).metadata()
  expect([stored.width, stored.height]).toEqual([200, 400])
  expect([input.meta.width, input.meta.height]).toEqual([200, 400])
})

describe('a photograph still in its own format (a folder on disk)', () => {
  it('is sent to a model the right way up', async () => {
    const sent = await shrinkImageForLlmTransport({ buffer: await sidewaysPhoto(2000, 1000), mimeType: 'image/jpeg' })
    expect([sent.wasShrunk, sent.width, sent.height]).toEqual([true, 512, 1024])
    expect(await redOnTop(sent.buffer)).toBe(true)
  })

  it('gets an upright thumbnail', async () => {
    const { buffer } = await generateThumbnail({ id: 'link', sha256: 'a'.repeat(64), read: () => sidewaysPhoto(400, 200) }, 100)
    expect(await redOnTop(buffer)).toBe(true)
  })
})
