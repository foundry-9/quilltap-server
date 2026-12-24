/**
 * A wardrobe item's picture as the viewers and grids take it: the tile shows
 * the thumbnail, the detail view the full picture.
 */

import { toWardrobeGalleryImage, type WardrobeImagesListResponse } from '@/lib/library/pictures'

const entry: WardrobeImagesListResponse['entries'][number] = {
  fileId: 'file-1',
  fileName: 'coat.webp',
  url: '/files/file-1',
  thumbnailUrl: '/files/file-1/thumb',
  mimeType: 'image/webp',
  fileSizeBytes: 2048,
  width: 640,
  height: 480,
  createdAt: '2026-01-02T03:04:05.000Z',
  generationPrompt: 'a red coat',
  generationModel: 'painter-1',
  itemId: 'item-1',
  itemTitle: 'Red Coat',
  locationLabel: 'Quilltap General',
  itemArchived: true,
  isCurrentItemImage: true,
  generationModeration: 'uncensored' as never,
}

describe('toWardrobeGalleryImage', () => {
  it('maps every field the viewers read', () => {
    expect(toWardrobeGalleryImage(entry)).toEqual({
      id: 'file-1',
      filename: 'coat.webp',
      filepath: '/files/file-1',
      url: '/files/file-1/thumb',
      fullUrl: '/files/file-1',
      mimeType: 'image/webp',
      size: 2048,
      width: 640,
      height: 480,
      createdAt: '2026-01-02T03:04:05.000Z',
      caption: null,
      tags: [],
      itemId: 'item-1',
      itemTitle: 'Red Coat',
      locationLabel: 'Quilltap General',
      itemArchived: true,
      isCurrentItemImage: true,
      generationPrompt: 'a red coat',
      generationModel: 'painter-1',
      generationModeration: 'uncensored',
    })
  })

  it('leaves unknown dimensions out and an unmarked picture unmarked', () => {
    const image = toWardrobeGalleryImage({ ...entry, width: null, height: null, generationModeration: undefined })
    expect(image.width).toBeUndefined()
    expect(image.height).toBeUndefined()
    expect(image.generationModeration).toBeNull()
  })
})
