/** The one list of pictures an upload takes, and its plain-words form (#1067). */

import sharp from 'sharp'

import {
  ACCEPTED_IMAGE_ACCEPT,
  ACCEPTED_IMAGE_FORMATS,
  ACCEPTED_IMAGE_TYPES,
  VISION_IMAGE_ACCEPT,
  VISION_IMAGE_FORMATS,
  VISION_IMAGE_TYPES,
  isAcceptedImageType,
} from '@/lib/files/accepted-image-types'
import { convertToWebP } from '@/lib/files/webp-conversion'
import { MIME_TYPE_CATEGORIES } from '@/lib/llm/attachment-support'

const FORMAT_NAMES: Record<string, string> = {
  'image/jpeg': 'JPEG',
  'image/jpg': 'JPEG',
  'image/png': 'PNG',
  'image/gif': 'GIF',
  'image/webp': 'WebP',
  'image/avif': 'AVIF',
  'image/svg+xml': 'SVG',
}

describe('accepted image types', () => {
  it.each(['image/heic', 'image/heif', 'image/tiff', 'image/bmp', 'text/plain', ''])('refuses %p', (type) => {
    expect(isAcceptedImageType(type)).toBe(false)
  })

  it('offers a file chooser exactly the types it takes', () => {
    expect(ACCEPTED_IMAGE_ACCEPT.split(',')).toEqual([...ACCEPTED_IMAGE_TYPES])
    expect(ACCEPTED_IMAGE_TYPES.every(isAcceptedImageType)).toBe(true)
  })

  it('names every type it takes, and no other', () => {
    const named = new Set(ACCEPTED_IMAGE_FORMATS.split(/, | or /))
    expect(named).toEqual(new Set(ACCEPTED_IMAGE_TYPES.map((type) => FORMAT_NAMES[type])))
  })
})

/** What a chooser offers when its picture goes on to a vision model (#1089). */
describe('vision image types', () => {
  it('is every accepted type but SVG', () => {
    expect(VISION_IMAGE_ACCEPT.split(',')).toEqual(ACCEPTED_IMAGE_TYPES.filter((type) => type !== 'image/svg+xml'))
    const named = new Set(VISION_IMAGE_FORMATS.split(/, | or /))
    expect(named).toEqual(new Set(VISION_IMAGE_TYPES.map((type) => FORMAT_NAMES[type])))
  })

  // Real sharp: the reason AVIF may be offered is that it is stored as WebP.
  it.each(VISION_IMAGE_TYPES)('stores %s as a type the vision providers read', async (type) => {
    const format = type.replace('image/', '').replace('jpg', 'jpeg') as 'jpeg' | 'png' | 'gif' | 'webp' | 'avif'
    const picture = await sharp({ create: { width: 16, height: 24, channels: 3, background: { r: 20, g: 90, b: 160 } } })
      .toFormat(format)
      .toBuffer()
    const stored = await convertToWebP(picture, type, `portrait.${format}`)
    expect(MIME_TYPE_CATEGORIES.images).toContain(stored.mimeType)
    expect(stored).toMatchObject({ width: 16, height: 24 })
    expect((await sharp(stored.buffer).metadata()).format).toBe('webp')
  })

  it('leaves out SVG because it is stored as it came, which no provider reads', async () => {
    const stored = await convertToWebP(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml', 'portrait.svg')
    expect(stored.mimeType).toBe('image/svg+xml')
    expect(MIME_TYPE_CATEGORIES.images).not.toContain(stored.mimeType)
  })
})
