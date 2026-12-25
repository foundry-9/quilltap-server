/** The one list of pictures an upload takes, and its plain-words form (#1067). */

import {
  ACCEPTED_IMAGE_ACCEPT,
  ACCEPTED_IMAGE_FORMATS,
  ACCEPTED_IMAGE_TYPES,
  isAcceptedImageType,
} from '@/lib/files/accepted-image-types'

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
