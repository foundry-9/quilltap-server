/**
 * `pictureFilename` (`lib/folder-browser/item-picture`).
 */

import { pictureFilename } from '@/lib/folder-browser/item-picture'

describe('pictureFilename', () => {
  it('slugs the title, falling back to the kind\'s stem', () => {
    expect(pictureFilename('Blue Velvet Gown', 'wardrobe_item')).toBe('Blue_Velvet_Gown.webp')
    expect(pictureFilename('***', 'inventory_object')).toBe('inventory_object.webp')
  })
})
